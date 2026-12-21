"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { validResponseMetadata } = require("../chat-response-metadata");
const { runUsageBreakdown } = require("./run-usage-breakdown");
const { cronFinalAnswer, publicCronEventFilter } = require("./cron-output-policy");
const { readEvents } = require("./transcript-read");
const { isComposioWatchContinuation } = require("./condition-watch-protocol");
const { runtimeFailureDetail, isInterruptedReply } = require("./runtime-failure-detail");
const {
  agentWorkspaceRoot,
  ensureAgentWorkspace,
  managedChatWorkspace,
} = require("./chat-workspace");
const { settingsForModelSwitch } = require("./chat-model-settings");
const { matchesRuntimeModel } = require("./runtime-model-selection");
const codexSessionProvider = require("./codex-session-provider");
const { federationInputProvenanceForOperationId } = require("../federation-chat-provenance");
const {
  MAX_FRAME_BYTES,
  createQueryCursorCodec,
  paginateChatServiceItems,
  paginateRunSubscription,
  validateChatServiceParams,
  validateChatServiceResult,
} = require("./chat-service-protocol");
const { createCodexChatHistoryMapper } = require("./codex-chat-history");
const { createLegacyBorrowedToolProjector } = require("./codex-thread-history-reader");
const { adaptCodexChatHistoryPage, fragmentHistoryItem } = require("./chat-history-adapter");
const { serviceError } = require("./security");
const { isLegacyBorrowedToolContent } = require("./shoggoth-memory/borrowed-memory-provenance.cjs");
const { resolveRuntimePermissionMode } = require("./runtime-permission-modes");
const activeMemoryCommand = require("./active-memory-command-protocol");
const {
  normalizeInteractiveRequestV1,
  mcpElicitationUsesApprovalWait,
} = require("../core/shoggoth-interaction-contract");
const { groupContinuationFromAnswer } = require("./continuation-interaction-evidence");
const { isBackgroundTaskReportEvent } = require("./background-task-protocol");
const { isPublishedNoticeEvent } = require("./notice-delivery-controller");

const RESTART_INTERRUPTION_CODES = new Set([
  "SERVICE_RESTARTED",
  "EXECUTION_CONTRACT_LOST",
  "RUNTIME_HOST_RESTARTED",
]);

function isRestartInterruption(run) {
  return run?.status === "interrupted" && RESTART_INTERRUPTION_CODES.has(run.errorCode);
}

const IMPLEMENTED_METHODS = new Set([
  "profile.list",
  "chat.session.list",
  "chat.session.create",
  "chat.session.model.set",
  "chat.session.settings.set",
  "chat.session.permission.set",
  "chat.session.rename",
  "chat.session.archive",
  "chat.session.delete",
  "chat.history",
  "chat.history.target",
  "chat.continuation.group.get",
  "chat.search",
  "chat.command.list",
  "chat.command.exec",
  "chat.send",
  "chat.send.accept",
  "chat.send.cancel",
  "chat.operation.get",
  "chat.operation.reconcile",
  "chat.steer",
  "chat.abort",
  "run.list",
  "run.get",
  "run.subscribe",
  "run.approval.respond",
  "run.input.respond",
]);

function requireMethods(value, methods, name) {
  if (!value || methods.some((method) => typeof value[method] !== "function")) {
    throw new TypeError(`ChatServiceController 需要 ${name}`);
  }
}

function controllerError(code, message) {
  return serviceError(code, message);
}

function stableEntries(items, keyOf) {
  return items.map((item) => ({ key: keyOf(item), item }));
}

function provesNoRemoteTurnWasAccepted(runs) {
  const preTurnTerminalStatuses = new Set(["failed", "canceled", "interrupted", "skipped"]);
  return (
    runs.length > 0 &&
    runs.every(
      (run) =>
        (run.runtimeTurnRef?.turnId ?? null) === null && preTurnTerminalStatuses.has(run.status),
    )
  );
}

function runtimeSessionIdOf(session) {
  return session?.runtimeSessionId ?? null;
}

function transcriptMessageText(event) {
  if (
    event.kind === "user" &&
    event.content?.transcriptType === "interaction.response" &&
    typeof event.content.displayText === "string"
  )
    return event.content.displayText;
  if (typeof event.content?.text === "string") return event.content.text;
  if (typeof event.content?.message === "string") return event.content.message;
  if (typeof event.content?.explanation === "string") return event.content.explanation;
  if (typeof event.content?.reason === "string") return event.content.reason;
  if (typeof event.content?.resultSummary === "string") return event.content.resultSummary;
  if (typeof event.content?.errorCode === "string") return event.content.errorCode;
  return "";
}

function searchSnippet(text, match) {
  let start = Math.min(text.length, Math.max(0, match - 60));
  // The previous code-point offset rounded a UTF-16 split past the pair.
  if (start > 0 && text.codePointAt(start - 1) > 0xffff) start++;
  if (text.length - start <= 180) return (start ? "…" : "") + text.slice(start);
  let end = start;
  for (let count = 0; count < 180 && end < text.length; count++) {
    end += text.codePointAt(end) > 0xffff ? 2 : 1;
  }
  return (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
}

function transcriptStructuredText(value) {
  if (!Array.isArray(value)) return "";
  return value
    .map((item) => {
      if (typeof item === "string") return item;
      if (!item || typeof item !== "object") return "";
      if (typeof item.text === "string") return item.text;
      if (typeof item.step === "string") return item.step;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function transcriptPlanEntries(event) {
  const entries = (Array.isArray(event.content?.plan) ? event.content.plan : [])
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const content =
        typeof item.step === "string"
          ? item.step
          : typeof item.content === "string"
            ? item.content
            : "";
      if (!content) return null;
      return {
        content,
        status:
          item.status === "inProgress"
            ? "in_progress"
            : typeof item.status === "string"
              ? item.status
              : "pending",
      };
    })
    .filter(Boolean);
  const delta =
    typeof event.content?.delta === "string" && event.content.delta
      ? event.content.delta
      : typeof event.content?.text === "string"
        ? event.content.text
        : "";
  if (delta && !entries.some((entry) => entry.content === delta)) {
    entries.push({ content: delta, status: "in_progress" });
  }
  return entries;
}

function transcriptMessage(event, role, content) {
  // Only explicit attachments belong in Chat. An automatic companionScreenshot
  // stays in the private transcript, even when the same image is shared later.
  const attachments = event.content?.attachments;
  const notice = event.content?.proactiveNotice;
  const showNotice =
    notice &&
    (notice.kind !== "condition_watch" ||
      (!event.contextExcluded &&
        !event.content.redacted &&
        !event.content.backgroundTaskReport &&
        isPublishedNoticeEvent(event)));
  const provenance =
    role === "user" ? federationInputProvenanceForOperationId(event.content?.operationId) : null;
  return {
    id: event.id,
    role,
    content,
    timestamp: event.occurredAt,
    ...(provenance ? { provenance } : {}),
    shoggoth: {
      transcriptSeq: event.seq,
      sourceEventId: event.id,
      ...(event.runId
        ? { runId: event.runId, displayId: `native-run:${event.runId}`, nativeUiVersion: 1 }
        : {}),
      contextExcluded: event.contextExcluded,
      ...((event.kind === "input" || event.content?.transcriptType === "interaction.response") &&
      typeof event.content?.requestId === "string"
        ? { promptRequestId: event.content.requestId }
        : {}),
      ...(role === "user" && event.content?.transcriptType === "interaction.response"
        ? { promptResponse: true }
        : {}),
      ...(role === "user" && attachments?.length
        ? { attachments: structuredClone(attachments) }
        : {}),
      ...(role === "user" && event.content?.connectorSelection?.length
        ? { connectorSelection: structuredClone(event.content.connectorSelection) }
        : {}),
      ...(role === "user" && event.content?.connectorSelectionSnapshot?.length
        ? { connectorSelectionSnapshot: structuredClone(event.content.connectorSelectionSnapshot) }
        : {}),
      ...(role === "user" && event.content?.pluginSelection?.length
        ? { pluginSelection: structuredClone(event.content.pluginSelection) }
        : {}),
      ...(role === "user" && event.content?.pluginSelectionSnapshot?.length
        ? { pluginSelectionSnapshot: structuredClone(event.content.pluginSelectionSnapshot) }
        : {}),
      ...(showNotice && notice.action === "agent_run" && event.content.watchFiles?.length
        ? { watchFiles: structuredClone(event.content.watchFiles) }
        : {}),
      ...(showNotice
        ? { proactiveNotice: structuredClone(notice), notificationCategory: "proactive" }
        : {}),
      ...(role === "assistant" && isBackgroundTaskReportEvent(event)
        ? {
            backgroundTaskReport: structuredClone(event.content.backgroundTaskReport),
            notificationCategory: "background_task",
          }
        : {}),
    },
  };
}

function transcriptToolName(content) {
  const tool = content?.tool;
  if (tool?.name === "memory_read" && isLegacyBorrowedToolContent(content)) return "tool";
  return typeof tool?.name === "string" && tool.name
    ? tool.name
    : typeof tool?.kind === "string" && tool.kind
      ? tool.kind
      : "tool";
}

function transcriptHistoryItem(event, runSource, getBackgroundReportPages) {
  if (event.kind === "user" && isComposioWatchContinuation(event.content)) return null;
  if (event.content?.importedFrom === "codex" && event.content.historyItem) {
    const item = structuredClone(event.content.historyItem),
      message = item.payload?.message;
    if (!message || item.fragment !== null)
      throw controllerError("CHAT_HISTORY_INVALID", "导入历史来源不完整");
    message.shoggoth = {
      ...message.shoggoth,
      sourceEventId: event.id,
      transcriptSeq: event.seq,
      contextExcluded: event.contextExcluded,
      ...(runSource ? { source: runSource } : {}),
    };
    delete message.shoggoth.groupContinuation;
    if (message.shoggoth.proactiveNotice?.kind === "condition_watch")
      delete message.shoggoth.proactiveNotice;
    return item;
  }
  const transcriptType = event.content?.transcriptType;
  let role;
  let type;
  let message;
  if (["user", "assistant"].includes(event.kind)) {
    if (event.kind === "user" && event.contextExcluded && transcriptType === "chat.context.resumed")
      return null;
    const text = transcriptMessageText(event);
    if (!text && !event.content?.attachments?.length) return null;
    role = event.kind;
    type = "text";
    message = transcriptMessage(event, role, [
      {
        type: "text",
        text,
        ...(role === "assistant" && event.content?.phase === "commentary"
          ? { activity: true }
          : {}),
        ...(role === "assistant" && event.content?.inspirationCitations?.length
          ? { inspirationCitations: event.content.inspirationCitations }
          : {}),
        ...(event.content?.segmentId
          ? { segmentId: event.content.segmentId, sourceEventId: event.id }
          : {}),
      },
    ]);
    if (message.shoggoth.backgroundTaskReport) {
      const pages = getBackgroundReportPages?.(event);
      if (pages?.length) {
        message.content.push(...pages);
        message.shoggoth.nativeUiVersion = 1;
      }
    }
    const groupContinuation = groupContinuationFromAnswer(event);
    if (groupContinuation) message.shoggoth.groupContinuation = groupContinuation;
  } else if (event.kind === "error") {
    // Maintenance failures stay in the journal. If a message still cannot be
    // sent, its own Run publishes the error. Recognize older receipts by ID
    // even when the WorkRun is no longer available.
    if (
      transcriptType === "terminal" &&
      (runSource === "compaction" ||
        /^(?:native-compaction-(?:advisory-)?|compaction-)[0-9a-f]{64}$/u.test(event.runId))
    )
      return null;
    const text = transcriptMessageText(event);
    if (!text) return null;
    role = "system";
    type = "error";
    message = transcriptMessage(event, role, [{ type: "text", text }]);
    if (transcriptType === "terminal") {
      const failure = runtimeFailureDetail(event.content.failure);
      if (failure) message.failure = failure;
      // The code drives remedies on reload (the error area's Compact context),
      // so it is kept whether or not the Runtime attached a failure detail.
      const errorCode = event.content.errorCode;
      if (typeof errorCode === "string" && /^[A-Z][A-Z0-9_]{0,127}$/u.test(errorCode))
        message.errorCode = errorCode;
      const requiredInputTokens = event.content.requiredInputTokens;
      if (Number.isSafeInteger(requiredInputTokens) && requiredInputTokens > 0) {
        message.shoggoth.requiredInputTokens = requiredInputTokens;
      }
    }
    if (transcriptType === "terminal" && isRestartInterruption(event.content)) {
      message.notice = "runInterrupted";
    }
  } else if (
    event.kind === "status" &&
    transcriptType === "context.native.compacted" &&
    event.contextExcluded === true &&
    typeof event.content.runtimeSessionId === "string" &&
    event.content.runtimeSessionId.length > 0
  ) {
    // This durable boundary is written only after native replacement succeeds.
    // Keep it visible across reload without inventing an assistant reply or
    // promoting an acknowledgement, start event or terminal Run into success.
    role = "assistant";
    type = "status";
    message = transcriptMessage(event, role, [
      { type: "text", text: "Context compacted", semanticType: "contextCompaction" },
    ]);
    message.notice = "contextCompacted";
  } else if (
    event.kind === "status" &&
    transcriptType === "context.renewed" &&
    event.contextExcluded === true &&
    typeof event.content.runtimeSessionId === "string" &&
    event.content.runtimeSessionId.length > 0
  ) {
    // Written after a full context continued on a fresh thread of the same
    // Binding (manual /compact or the automatic path). Display only.
    role = "assistant";
    type = "status";
    message = transcriptMessage(event, role, [{ type: "text", text: "Context renewed" }]);
    message.notice = "contextRenewed";
  } else if (transcriptType === "reasoning") {
    const text = transcriptStructuredText(event.content?.reasoning);
    if (!text) return null;
    role = "assistant";
    type = "thinking";
    message = transcriptMessage(event, role, [{ type: "thinking", thinking: text }]);
  } else if (transcriptType === "plan") {
    const planEntries = transcriptPlanEntries(event);
    if (!planEntries.length) return null;
    role = "assistant";
    type = "plan";
    message = transcriptMessage(event, role, [{ type: "plan", planEntries }]);
  } else if (event.kind === "tool_call") {
    const tool = event.content?.tool;
    const toolName = transcriptToolName(event.content);
    const args =
      tool?.displayArgs && typeof tool.displayArgs === "object" && !Array.isArray(tool.displayArgs)
        ? structuredClone(tool.displayArgs)
        : undefined;
    role = "assistant";
    type = "tool";
    message = transcriptMessage(event, role, [
      {
        type: "toolCall",
        toolName,
        ...(typeof event.content?.toolCallId === "string"
          ? { toolCallId: event.content.toolCallId }
          : {}),
        ...(args === undefined ? {} : { arguments: args }),
      },
    ]);
  } else if (event.kind === "tool_result") {
    const tool = event.content?.tool;
    const toolName = transcriptToolName(event.content);
    const failed = tool?.status === "failed";
    const result =
      typeof tool?.resultSummary === "string" && tool.resultSummary
        ? tool.resultSummary
        : typeof tool?.errorCode === "string"
          ? tool.errorCode
          : "";
    const args =
      tool?.displayArgs && typeof tool.displayArgs === "object" && !Array.isArray(tool.displayArgs)
        ? structuredClone(tool.displayArgs)
        : undefined;
    const durationS =
      Number.isSafeInteger(tool?.durationMs) && tool.durationMs > 0
        ? tool.durationMs / 1000
        : undefined;
    role = "toolResult";
    type = "tool";
    message = transcriptMessage(event, role, [
      {
        type: "toolResult",
        name: toolName,
        content: result,
        is_error: failed,
        ...(require("../core/plugin-app-call-reference").pluginAppCallId(tool?.pluginAppCallId)
          ? { pluginAppCallId: tool.pluginAppCallId }
          : {}),
        ...(typeof event.content?.toolCallId === "string"
          ? { toolCallId: event.content.toolCallId }
          : {}),
        ...(args === undefined ? {} : { arguments: args }),
        ...(durationS === undefined ? {} : { durationS }),
      },
    ]);
  } else if (event.kind === "input") {
    const { transcriptType: requestType, ...payload } = event.content || {};
    let text, promptQuestion;
    try {
      const request = normalizeInteractiveRequestV1({
        runId: event.runId,
        eventType: requestType,
        payload,
        expiresAt: payload.expiresAt ?? null,
      });
      if (request.kind === "user_input")
        promptQuestion = request.message || request.fields[0]?.label;
      text = [
        request.title,
        request.message,
        ...request.fields.map((field) =>
          [
            field.label,
            ...(field.options || []).map(
              (option) => `${option.label}${option.description ? ` — ${option.description}` : ""}`,
            ),
          ]
            .filter(Boolean)
            .join("\n"),
        ),
      ]
        .filter(Boolean)
        .join("\n\n");
    } catch {
      text = "交互请求详情未保留";
    }
    role = "assistant";
    type = "text";
    message = transcriptMessage(event, role, [{ type: "text", text }]);
    if (promptQuestion)
      message.shoggoth.promptQuestion = Array.from(promptQuestion).slice(0, 240).join("");
  } else if (event.kind === "artifact") {
    role = "assistant";
    type = "text";
    if (event.content?.pageArtifact) {
      const part = require("./page-contract").normalizePagePart(event.content.pageArtifact);
      if (part.sourceEventId !== event.id)
        throw controllerError("CHAT_HISTORY_INVALID", "页面组件来源无效");
      message = transcriptMessage(event, role, [part]);
    } else if (event.content?.uiArtifact) {
      // Historical v1 HTML cards degrade read-only to their saved text summary.
      const legacy = event.content.uiArtifact;
      const fallback =
        typeof event.content.text === "string" && event.content.text.trim()
          ? event.content.text
          : legacy?.title
            ? `[交互卡片：${legacy.title}] ${legacy.summary || ""}`.trim()
            : null;
      if (!fallback) return null;
      message = transcriptMessage(event, role, [{ type: "text", text: fallback }]);
    } else {
      const text = transcriptMessageText(event);
      if (!text) return null;
      message = transcriptMessage(event, role, [{ type: "text", text }]);
    }
  } else {
    return null;
  }
  if (runSource) message.shoggoth.source = runSource;
  return {
    id: event.id,
    runId: event.runId,
    role,
    type,
    payload: { message },
    createdAt: event.occurredAt,
    fragment: null,
  };
}

// Older command compactions wrote an unbound native receipt immediately
// followed by a second command receipt. Hide only that exact producer pair;
// keep the journal, distinct native cycles and all intervening turns intact.
function withoutLegacyCompactionDuplicates(events, precedingEvent) {
  const { transcriptEventId } = require("./transcript-store");
  return events.filter((event, index) => {
    const previous = index === 0 ? precedingEvent : events[index - 1];
    return !(
      event.content?.transcriptType === "context.native.compacted" &&
      event.contextExcluded === true &&
      event.runId &&
      event.id === transcriptEventId("native-context-compacted", event.runId, "command") &&
      previous?.content?.transcriptType === "context.native.compacted" &&
      previous.contextExcluded === true &&
      previous.runId === null &&
      !previous.content.compactionId &&
      !event.content.compactionId &&
      previous.content.runtimeSessionId === event.content.runtimeSessionId &&
      event.seq === previous.seq + 1 &&
      event.occurredAt >= previous.occurredAt &&
      event.occurredAt - previous.occurredAt < 1000
    );
  });
}

// Non-streaming providers can emit full text/reasoning in both lifecycle
// events. Keep the last non-empty snapshot of that Run's exact segment/item;
// a late empty completion must not erase the earlier public content.
function supersededDisplaySnapshotIds(events) {
  const identity = (event) => {
    if (!event.runId) return null;
    if (
      event.kind === "assistant" &&
      typeof event.content?.segmentId === "string" &&
      event.content.segmentId
    )
      return JSON.stringify([event.runId, "text", event.content.segmentId]);
    if (
      event.content?.transcriptType === "reasoning" &&
      typeof event.content.itemId === "string" &&
      event.content.itemId
    )
      return JSON.stringify([event.runId, "reasoning", event.content.itemId]);
    return null;
  };
  const last = new Map();
  for (const event of events) {
    const key = identity(event);
    if (!key) continue;
    const text =
      event.content?.transcriptType === "reasoning"
        ? transcriptStructuredText(event.content.reasoning)
        : transcriptMessageText(event);
    if (text.trim()) last.set(key, event.id);
  }
  return new Set(
    events
      .filter((event) => {
        const key = identity(event);
        if (!key) return false;
        const kept = last.get(key);
        return kept !== undefined && kept !== event.id;
      })
      .map((event) => event.id),
  );
}

const ARK_DEEPSEEK_FLASH = "deepseek-v4.1-flash";

function unphasedCodexText(event) {
  const content = event?.content;
  return (
    event?.kind === "assistant" &&
    event.contextExcluded === false &&
    event.runtimeRef?.runtime === "codex" &&
    !!event.runtimeRef.turnId &&
    content?.transcriptType === "text" &&
    content.method === "item/completed" &&
    content.phase == null &&
    content.delivery == null &&
    !!content.segmentId &&
    typeof content.text === "string" &&
    !!content.text.trim()
  );
}

// Ark's unphased messages immediately before tool starts are visible progress.
// Infer only the display activity, from a completed turn with a separate answer.
function arkProgressCandidates(events, terminalByRun, finalTextByRun, superseded) {
  const candidates = new Map();
  for (const [runId, terminal] of terminalByRun) {
    const { status, responseMetadata } = terminal.content;
    const answer = finalTextByRun.get(runId);
    if (
      status !== "completed" ||
      responseMetadata?.modelSource !== "reported" ||
      responseMetadata.models?.length !== 1 ||
      responseMetadata.models[0] !== ARK_DEEPSEEK_FLASH ||
      !unphasedCodexText(answer) ||
      answer.seq >= terminal.seq ||
      terminal.runtimeRef?.turnId !== answer.runtimeRef.turnId
    )
      continue;
    candidates.set(runId, {
      answer,
      notes: new Set(),
      lastToolSeq: 0,
      userCount: 0,
      ineligible: false,
    });
  }
  if (!candidates.size) return candidates;
  for (const [index, event] of events.entries()) {
    const candidate = candidates.get(event.runId);
    if (!candidate || candidate.ineligible) continue;
    if (
      (event.kind === "assistant" && event.content?.phase != null) ||
      event.kind === "input" ||
      event.kind === "approval" ||
      (event.kind === "user" && ++candidate.userCount > 1)
    ) {
      candidate.ineligible = true;
      continue;
    }
    if (event.kind !== "tool_call" && event.kind !== "tool_result") continue;
    candidate.lastToolSeq = event.seq;
    const previous = events[index - 1];
    if (
      event.kind === "tool_call" &&
      event.content?.transcriptType === "tool.start" &&
      previous?.runId === event.runId &&
      unphasedCodexText(previous) &&
      !superseded.has(previous.id) &&
      previous.runtimeRef.turnId === candidate.answer.runtimeRef.turnId &&
      event.runtimeRef?.turnId === previous.runtimeRef.turnId
    ) {
      candidate.notes.add(previous.id);
    }
  }
  for (const [runId, candidate] of candidates) {
    // Chat keeps the first two distinct progress notes inline.
    if (
      candidate.ineligible ||
      candidate.notes.size < 3 ||
      candidate.lastToolSeq >= candidate.answer.seq
    )
      candidates.delete(runId);
  }
  return candidates;
}

function isArkDeepSeekFlashTurn(records, ref) {
  return (
    records.length > 0 &&
    records.every(
      (record) =>
        record.runtime === "codex" &&
        record.source === "chat" &&
        record.runtimeAccountId === ref.runtimeAccountId &&
        record.threadId === ref.sessionId &&
        record.turnId === ref.turnId &&
        record.provider === "volcengine" &&
        record.model === ARK_DEEPSEEK_FLASH,
    )
  );
}

function transcriptHistoryPosition(params, cursorCodec) {
  const query = {
    method: "chat.history",
    params: {
      sessionKey: params.sessionKey,
      limit: params.limit,
      ...(params.auditRunId ? { auditRunId: params.auditRunId } : {}),
      ...(params.cronReportRunId ? { cronReportRunId: params.cronReportRunId } : {}),
    },
  };
  let beforeSeq = Number.MAX_SAFE_INTEGER,
    beforeIndex = 0;
  if (params.cursor !== null) {
    try {
      const position = cursorCodec.decode(params.cursor, query).position;
      if (!/^[1-9][0-9]*(?::[0-9]+)?$/u.test(position)) throw new Error("invalid cursor");
      const [seq, index = "0"] = position.split(":");
      beforeSeq = Number(seq);
      beforeIndex = Number(index);
      if (
        !Number.isSafeInteger(beforeSeq) ||
        beforeSeq < 1 ||
        !Number.isSafeInteger(beforeIndex) ||
        beforeIndex < 0 ||
        beforeIndex > 2048
      )
        throw new Error("invalid cursor");
    } catch {
      throw controllerError("CHAT_HISTORY_CURSOR_INVALID", "Transcript history cursor 无效");
    }
  }
  return { query, beforeSeq, beforeIndex };
}

function paginateTranscriptEvents(options) {
  const {
    params,
    responseId,
    cursorCodec,
    position: { query, beforeSeq, beforeIndex },
  } = options;
  const retrySources = new Map();
  for (const event of options.events) {
    if (
      event.kind === "user" &&
      event.contextExcluded &&
      event.content?.transcriptType === "chat.context.resumed"
    ) {
      retrySources.set(event.runId, event.content.retryOf);
    }
  }
  const resumed = new Set(retrySources.values());
  const superseded = supersededDisplaySnapshotIds(options.events);
  // Use the same final answer as the feed, including the display object of
  // large replies. Later progress or async messages are not the report.
  const report = params.cronReportRunId
    ? cronFinalAnswer(
        options.events.filter((event) => !superseded.has(event.id)),
        options.resolveDisplay,
      )
    : null;
  // One footer per native response, even when it has several text/tool/UI
  // segments or the final message lives on a different history page.
  const finalTextByRun = new Map();
  const savedMetadata = new Map(),
    terminalByRun = new Map();
  for (const event of options.events)
    if (event.content?.transcriptType === "terminal") {
      terminalByRun.set(event.runId, event);
      if (validResponseMetadata(event.content.responseMetadata))
        savedMetadata.set(event.runId, event.content.responseMetadata);
    }
  for (const event of options.events)
    if (
      event.runId &&
      event.kind === "assistant" &&
      event.content?.delivery !== "async" &&
      (event.content?.phase == null || event.content.phase === "final_answer") &&
      transcriptMessageText(event)
    ) {
      const previous = finalTextByRun.get(event.runId);
      if (
        !previous ||
        event.content?.phase === "final_answer" ||
        previous.content?.phase !== "final_answer"
      )
        finalTextByRun.set(event.runId, event);
    }
  const progressCandidates = options.getRunUsage
    ? arkProgressCandidates(options.events, terminalByRun, finalTextByRun, superseded)
    : new Map();
  // Approval requests and decisions remain in the transcript for audit/context,
  // but are not conversation messages. Live cards come from run subscriptions.
  // Resolve request identities across the full transcript before pagination so
  // decisions stay hidden even when their request is on another page.
  const isApproval = (event) =>
    event.kind === "approval" ||
    (event.kind === "input" && mcpElicitationUsesApprovalWait(event.content));
  const requestKey = (event) => JSON.stringify([event.runId, event.content?.requestId]);
  const approvalRequests = new Set(options.events.filter(isApproval).map(requestKey));
  const inputRequests = new Map(
    options.events
      .filter((event) => event.kind === "input" && !isApproval(event))
      .map((event) => [requestKey(event), event]),
  );
  const selected = [];
  let hasMore = false;
  let bytes = Buffer.byteLength(
    `${JSON.stringify({
      id: responseId,
      ok: true,
      result: { messages: [], nextCursor: null, hasMore: false },
    })}\n`,
    "utf8",
  );
  // Cross-page relationships above use journal metadata. Resolve full message
  // bodies and fragments only as far back as this page and its lookahead.
  scan: for (let offset = options.events.length - 1; offset >= 0; offset--) {
    const event = options.events[offset];
    if (params.cronReportRunId && event.id !== report?.id) continue;
    if (
      event.seq > beforeSeq ||
      (event.seq === beforeSeq && beforeIndex === 0) ||
      superseded.has(event.id) ||
      isApproval(event) ||
      (resumed.has(event.runId) &&
        event.kind === "error" &&
        event.content?.errorCode === "PRODUCT_COMPACTION_TIMEOUT") ||
      (event.content?.transcriptType === "interaction.response" &&
        approvalRequests.has(requestKey(event)))
    )
      continue;
    const runSource = event.runId ? options.getRunSource?.(event.runId) : undefined;
    if (runSource === "proactive") continue;

    let display = report || options.resolveDisplay?.(event) || event;
    const request =
      event.kind === "user" && event.content?.transcriptType === "interaction.response"
        ? inputRequests.get(requestKey(event))
        : undefined;
    // Rewrite the technical envelope of a legacy reply only when its exact
    // Run/request identifies a single field.
    if (
      request &&
      event.content.displayText === undefined &&
      typeof event.content.text === "string"
    ) {
      try {
        const normalized = normalizeInteractiveRequestV1({
          runId: event.runId,
          eventType: "prompt",
          payload: request.content,
        });
        const field = normalized.fields.length === 1 ? normalized.fields[0] : null;
        const prefix = field ? `补充：${field.id}: ` : null;
        const value =
          prefix && event.content.text.startsWith(prefix)
            ? event.content.text.slice(prefix.length)
            : null;
        const text =
          event.content.text === "补充：取消补充"
            ? "取消补充"
            : value === null
              ? null
              : field.secret
                ? "[隐藏]"
                : (field.options.find((option) => option.value === value)?.label ?? value);
        if (text !== null)
          display = { ...display, content: { ...display.content, displayText: text } };
      } catch {
        /* A missing/redacted schema never authorizes text rewriting. */
      }
    }
    const item = transcriptHistoryItem(display, runSource, options.getBackgroundReportPages);
    if (!item) continue;
    const progress = progressCandidates.get(event.runId);
    if (progress?.notes.has(event.id)) {
      progress.verified ??= isArkDeepSeekFlashTurn(
        options.getRunUsage(event.runId),
        progress.answer.runtimeRef,
      );
      if (progress.verified) item.payload.message.content[0].activity = true;
    }
    if (item.type === "error") {
      const message = item.payload.message;
      if (isInterruptedReply(event.content.status, message.errorCode)) {
        // Project the saved action separately from the interrupted reply.
        // Keep the original terminal in the WorkRun, transcript and audit.
        const savedWatch = options.hasConfirmedFollowUp?.(event.runId);
        const savedSchedule = options.hasConfirmedSchedule?.(event.runId);
        if (savedSchedule || savedWatch) {
          message.errorCode = savedSchedule
            ? savedWatch
              ? "TASKS_SAVED_REPLY_INTERRUPTED"
              : "SCHEDULE_SAVED_REPLY_INTERRUPTED"
            : "FOLLOW_UP_CREATED_REPLY_INTERRUPTED";
          message.content[0].text = message.errorCode;
          message.notice = savedSchedule
            ? savedWatch
              ? "tasksSaved"
              : "scheduleSaved"
            : "followUpCreated";
        }
      }
      if (
        message.errorCode === "PRODUCT_COMPACTION_TIMEOUT" &&
        event.runId === options.getSummaryRecoveryRunId()
      ) {
        message.shoggoth.canCompactAndContinue = true;
      }
      const originalRun = retrySources.get(event.runId);
      if (originalRun) message.shoggoth.contextRecoverySourceRunId = originalRun;
    }
    if (finalTextByRun.get(event.runId)?.id === event.id) {
      const metadata = savedMetadata.get(event.runId) ?? options.getResponseMetadata?.(event.runId);
      if (metadata) item.payload.message.responseMetadata = metadata;
      const timing = options.getTurnTiming?.(event.runId);
      if (timing) item.payload.message.shoggoth.turnTiming = timing;
    }
    const legacyTool =
      ["tool_call", "tool_result"].includes(display.kind) &&
      isLegacyBorrowedToolContent(display.content)
        ? display
        : null;
    const parts = fragmentHistoryItem(item, display.content);
    // Keep adjacent large messages on separate logical pages. Otherwise the
    // final fragment of one can force loading the entire preceding message.
    if (selected.length && parts.length > 1) {
      hasMore = true;
      break scan;
    }
    const end = event.seq === beforeSeq ? Math.min(parts.length, beforeIndex) : parts.length;
    for (let index = end - 1; index >= 0; index--) {
      if (selected.length === params.limit) {
        hasMore = true;
        break scan;
      }
      const part = parts[index];
      const nextBytes =
        bytes + Buffer.byteLength(JSON.stringify(part), "utf8") + (selected.length ? 1 : 0);
      if (nextBytes > MAX_FRAME_BYTES) {
        hasMore = true;
        break scan;
      }
      selected.push({ seq: event.seq, index, item: part, legacyTool, runSource });
      bytes = nextBytes;
    }
  }
  selected.reverse();
  // Legacy tool receipts contain no body. Restore only the selected page and
  // keep the original sequence and cursor even when the native store is gone.
  for (const entry of selected) {
    if (!entry.legacyTool || entry.item.fragment !== null) continue;
    const display = options.projectLegacyTool(entry.legacyTool);
    if (display !== entry.legacyTool) entry.item = transcriptHistoryItem(display, entry.runSource);
  }
  while (selected.length > 0) {
    const nextCursor = hasMore
      ? cursorCodec.encode({
          query,
          position: `${selected[0].seq}:${selected[0].index}`,
        })
      : null;
    const result = { messages: selected.map((entry) => entry.item), nextCursor, hasMore };
    if (
      Buffer.byteLength(`${JSON.stringify({ id: responseId, ok: true, result })}\n`, "utf8") <=
      MAX_FRAME_BYTES
    )
      return validateChatServiceResult("chat.history", result);
    selected.shift();
    hasMore = true;
  }
  if (hasMore) {
    throw controllerError("CHAT_HISTORY_ITEM_TOO_LARGE", "Transcript history item 超过协议限制");
  }
  return validateChatServiceResult("chat.history", {
    messages: [],
    nextCursor: null,
    hasMore: false,
  });
}

function resolveProfileWorkspace(options = {}) {
  const { paths, profile, requested } = options;
  const errorCode = options.errorCode || "CHAT_SESSION_INVALID";
  if (!paths?.defaultWorkspaceDir || !paths?.trustedRoot || !profile?.id) {
    throw controllerError(errorCode, "AgentProfile workspace 解析参数无效");
  }
  if (
    options.sessionOperationId !== undefined &&
    (typeof options.sessionOperationId !== "string" ||
      options.sessionOperationId.length === 0 ||
      options.sessionOperationId.length > 512 ||
      !options.sessionOperationId.isWellFormed() ||
      options.sessionOperationId.includes("\0"))
  ) {
    throw controllerError(errorCode, "ChatSession workspace 标识无效");
  }
  const candidate =
    requested ?? (options.sessionOperationId === undefined ? profile.defaultCwd : null);
  if (candidate != null) {
    if (!path.isAbsolute(candidate)) {
      throw controllerError(errorCode, "workspace 必须是绝对路径");
    }
    return path.normalize(candidate);
  }

  return ensureAgentWorkspace(paths, profile.id);
}

function createChatServiceController(options = {}) {
  const inspiration = () => options.getInspirationService?.() || null;
  const isGroupCronSession = (sessionKey) => options.isGroupCronSession?.(sessionKey) === true;
  const isInternalSession = (sessionKey) =>
    options.isInternalSession?.(sessionKey) === true || isGroupCronSession(sessionKey);
  const sessionRuns = (key, query = {}) =>
    typeof options.coordinator?.listSessionRuns === "function"
      ? options.coordinator.listSessionRuns(key, query)
      : options.coordinator.listRuns({ ...query, source: "chat", sourceId: key });
  const runSessionKey = (run) =>
    typeof options.coordinator?.getRunSessionKey === "function"
      ? options.coordinator.getRunSessionKey(run)
      : run?.source === "chat"
        ? run.sourceId
        : null;
  if (!options.paths?.defaultWorkspaceDir || !options.paths?.trustedRoot) {
    throw new TypeError("ChatServiceController 需要 Service paths");
  }
  requireMethods(options.productStore, ["listAgentProfiles", "getAgentProfile"], "ProductStore");
  requireMethods(options.chatSessionStore, ["listSessions", "createSession"], "ChatSessionStore");
  requireMethods(
    options.coordinator,
    ["listRuns", "getRun", "send", "subscribeRun"],
    "WorkRunCoordinator",
  );
  if (options.now !== undefined && typeof options.now !== "function") {
    throw new TypeError("ChatServiceController now 必须是函数");
  }
  if (options.randomUUID !== undefined && typeof options.randomUUID !== "function") {
    throw new TypeError("ChatServiceController randomUUID 必须是函数");
  }
  const productStore = options.productStore;
  const chatSessionStore = options.chatSessionStore;
  const coordinator = options.coordinator;
  const transcriptStore = options.transcriptStore || null;
  if (transcriptStore) {
    requireMethods(
      transcriptStore,
      ["ensureSession", "listEvents", "importHistoryItems", "getSessionDerivedTitle"],
      "TranscriptStore",
    );
  }
  if (options.runtimeSessionOwnershipStore !== undefined) {
    requireMethods(
      options.runtimeSessionOwnershipStore,
      ["assertOwned", "mark"],
      "RuntimeSessionOwnershipStore",
    );
  }
  const runtimeSessionOwnershipStore = options.runtimeSessionOwnershipStore || null;
  const now = options.now || Date.now;
  const randomUUID = options.randomUUID || crypto.randomUUID;
  const cursorCodec = createQueryCursorCodec({ secret: options.cursorSecret });
  let historyMapper = null;
  const historyPageCache = new Map();
  const MAX_HISTORY_PAGE_CACHE = 64;
  let lifecycleState = "constructed";
  let lifecycleGeneration = 0;
  let openPromise = null;
  let closePromise = null;
  const inFlight = new Set();
  const remoteOperationsInFlight = new Map();

  async function acquireRuntime(profile, workspace, sessionAffinity = null) {
    const binding = {
      runtime: profile.runtime,
      runtimeProfileId: profile.runtimeProfileId,
      runtimeAccountId: profile.runtimeAccountId,
    };
    const acquireOptions = {
      permissionPolicy: profile.permissionPolicy,
      workspace,
      ...(sessionAffinity ? { sessionAffinity } : {}),
    };
    if (typeof options.runtimeManager?.acquire === "function") {
      return options.runtimeManager.acquire(binding, acquireOptions);
    }
    if (typeof options.runtimePool?.acquire === "function") {
      return options.runtimePool.acquire(binding, acquireOptions);
    }
    requireMethods(options.runtimePool, ["get"], "RuntimeManager");
    return options.runtimePool.get(binding, acquireOptions);
  }

  function lifecycleError(commitUncertain = false) {
    return controllerError(
      commitUncertain ? "CHAT_SESSION_COMMIT_UNCERTAIN" : "SERVICE_UNAVAILABLE",
      commitUncertain
        ? "远端线程可能已完成，但 Controller 已进入关闭阶段"
        : "ChatServiceController 当前不可接受请求",
    );
  }

  function fence(generation, commitUncertain = false) {
    if (generation !== lifecycleGeneration || !["opening", "open"].includes(lifecycleState)) {
      throw lifecycleError(commitUncertain);
    }
  }

  function getHistoryMapper() {
    if (historyMapper) return historyMapper;
    if (!options.schemaContract) {
      throw controllerError("BACKEND_NOT_READY", "Codex history schema contract 未就绪");
    }
    historyMapper = createCodexChatHistoryMapper({
      schemaContract: options.schemaContract,
      cursorSecret: options.cursorSecret,
    });
    return historyMapper;
  }

  function profileForSession(session) {
    const profile =
      productStore.resolveAgentRuntimeProfile?.(
        session.profileId,
        session.runtimeBindingId ?? undefined,
      ) || productStore.getAgentProfile(session.profileId);
    if (
      !profile ||
      profile.id !== session.profileId ||
      profile.enabled !== true ||
      typeof profile.backendId !== "string" ||
      typeof profile.runtime !== "string" ||
      typeof profile.runtimeProfileId !== "string" ||
      typeof profile.runtimeAccountId !== "string"
    ) {
      throw controllerError("BACKEND_NOT_READY", "ChatSession 没有唯一 Runtime Profile binding");
    }
    return profile;
  }

  function ownershipInput(profile, session, runtimeSessionId) {
    return {
      binding: {
        runtime: profile.runtime,
        runtimeProfileId: profile.runtimeProfileId,
        runtimeAccountId: profile.runtimeAccountId,
      },
      sessionId: runtimeSessionId,
      profileId: profile.id,
      workspace: session.workspace,
    };
  }

  function assertSessionOwned(profile, session, runtimeSessionId) {
    if (!runtimeSessionOwnershipStore) return null;
    return runtimeSessionOwnershipStore.assertOwned(
      ownershipInput(profile, session, runtimeSessionId),
    );
  }

  async function runRemoteOperation(method, params, generation) {
    requireMethods(
      chatSessionStore,
      ["getSession", "requestRename", "requestArchive", "requestDelete", "completeRemoteOperation"],
      "ChatSessionStore remote operations",
    );
    const kind = method.slice("chat.session.".length);
    let preparedHost = null;
    let preparedProfile = null;
    const preparedSession = chatSessionStore.getSession(params.sessionKey);
    if (preparedSession && runtimeSessionIdOf(preparedSession) !== null) {
      preparedProfile = profileForSession(preparedSession);
      assertSessionOwned(preparedProfile, preparedSession, runtimeSessionIdOf(preparedSession));
      if (kind === "delete") {
        preparedHost = await acquireRuntime(
          preparedProfile,
          preparedSession.workspace,
          runtimeSessionIdOf(preparedSession),
        );
        fence(generation);
        if (preparedHost.capabilities && preparedHost.capabilities["session.delete"] !== true) {
          throw controllerError(
            "RUNTIME_CAPABILITY_UNSUPPORTED",
            "The bound Runtime does not support physical session deletion",
          );
        }
      }
    }
    let operation;
    if (kind === "rename") {
      operation = chatSessionStore.requestRename(
        params.sessionKey,
        params.title,
        params.operationId,
        params.createdAt,
      );
    } else if (kind === "archive") {
      operation = chatSessionStore.requestArchive(
        params.sessionKey,
        params.operationId,
        params.createdAt,
      );
    } else {
      // Revocation precedes the existing durable delete request. A failed
      // revocation cannot leave an invisible, still-usable chat credential.
      const deleting = chatSessionStore.getSession(params.sessionKey);
      if (deleting && options.revokeSessionSecrets) await options.revokeSessionSecrets(deleting);
      operation = chatSessionStore.requestDelete(
        params.sessionKey,
        params.operationId,
        params.createdAt,
      );
    }
    if (operation.state === "completed") {
      return validateChatServiceResult(method, {
        session: chatSessionStore.getSession(params.sessionKey),
        operation,
      });
    }
    const existing = remoteOperationsInFlight.get(operation.operationId);
    if (existing) return existing;
    const execution = (async () => {
      const session = chatSessionStore.getSession(params.sessionKey);
      const runtimeSessionId = runtimeSessionIdOf(session);
      if (!session) {
        throw controllerError("CHAT_SESSION_NOT_READY", "ChatSession 尚未绑定 Codex thread");
      }
      const detached =
        runtimeSessionId === null &&
        (["ready", "archived", "delete_pending"].includes(session.status) ||
          (session.status === "draft" &&
            chatSessionStore.isCompanionSession?.(session.sessionKey)));
      if (runtimeSessionId === null && !detached) {
        throw controllerError("CHAT_SESSION_NOT_READY", "ChatSession 尚未绑定 Codex thread");
      }
      // title=null 表示清空 Shoggoth 本地标签。Codex thread/name/set 只接受 string，
      // 因此该操作确定性地跳过远端调用；crash recovery 重放时也采用相同策略。
      const localTitleClear = kind === "rename" && operation.title === null;
      if (!localTitleClear && !detached) {
        const profile = preparedProfile || profileForSession(session);
        assertSessionOwned(profile, session, runtimeSessionId);
        const host =
          preparedHost || (await acquireRuntime(profile, session.workspace, runtimeSessionId));
        fence(generation);
        const runtimeMethod =
          kind === "rename"
            ? "sessionRename"
            : kind === "archive"
              ? "sessionArchive"
              : "sessionDelete";
        const legacyMethod =
          kind === "rename"
            ? "threadSetName"
            : kind === "archive"
              ? "threadArchive"
              : "threadDelete";
        const hostParams =
          kind === "rename"
            ? { sessionId: runtimeSessionId, name: operation.title }
            : { sessionId: runtimeSessionId };
        let response;
        if (typeof host[runtimeMethod] === "function") {
          response = await host[runtimeMethod](hostParams);
        } else {
          requireMethods(host, [legacyMethod], `RuntimeHandle ${runtimeMethod}`);
          response = await host[legacyMethod](
            kind === "rename"
              ? { threadId: runtimeSessionId, name: operation.title }
              : { threadId: runtimeSessionId },
          );
        }
        fence(generation, true);
        if (
          profile.runtime === "codex" &&
          typeof options.schemaContract?.validateResponse === "function" &&
          typeof host[runtimeMethod] !== "function"
        ) {
          options.schemaContract.validateResponse(legacyMethod, response);
        }
      }
      if (runtimeSessionOwnershipStore && (kind === "archive" || kind === "delete")) {
        for (const retired of session.retiredRuntimeSessions || []) {
          const binding = productStore.getAgentRuntimeBinding(session.profileId, retired.bindingId);
          if (
            !binding ||
            binding.runtime !== retired.runtime ||
            binding.runtimeAccountId !== retired.runtimeAccountId
          ) {
            throw controllerError("CHAT_SESSION_COMMIT_UNCERTAIN", "历史会话 Binding 无法核验");
          }
          runtimeSessionOwnershipStore.mark({
            binding: {
              runtime: binding.runtime,
              runtimeProfileId: binding.runtimeProfileId,
              runtimeAccountId: binding.runtimeAccountId,
            },
            profileId: session.profileId,
            sessionId: retired.runtimeSessionId,
            workspace: session.workspace,
            status: kind === "archive" ? "archived" : "deleted",
          });
        }
      }
      let completedSession;
      try {
        // After a durable delete request and successful remote removal. A retry
        // can finish this cleanup while the session is still delete_pending.
        if (kind === "delete" && chatSessionStore.isCompanionSession?.(session.sessionKey)) {
          options.discardCompanionImages?.(session.sessionKey);
        }
        completedSession = chatSessionStore.completeRemoteOperation(operation.operationId);
        operation =
          kind === "rename"
            ? chatSessionStore.requestRename(
                params.sessionKey,
                params.title,
                params.operationId,
                params.createdAt,
              )
            : kind === "archive"
              ? chatSessionStore.requestArchive(
                  params.sessionKey,
                  params.operationId,
                  params.createdAt,
                )
              : chatSessionStore.requestDelete(
                  params.sessionKey,
                  params.operationId,
                  params.createdAt,
                );
      } catch (error) {
        const uncertain = controllerError(
          "CHAT_SESSION_COMMIT_UNCERTAIN",
          "ChatSession operation 本地提交结果不确定",
        );
        uncertain.cause = error;
        throw uncertain;
      }
      if (
        runtimeSessionOwnershipStore &&
        runtimeSessionId !== null &&
        (kind === "archive" || kind === "delete")
      ) {
        const profile = preparedProfile || profileForSession(session);
        runtimeSessionOwnershipStore.mark({
          ...ownershipInput(profile, session, runtimeSessionId),
          status: kind === "archive" ? "archived" : "deleted",
        });
      }
      return validateChatServiceResult(method, { session: completedSession, operation });
    })();
    remoteOperationsInFlight.set(operation.operationId, execution);
    void execution
      .finally(() => {
        if (remoteOperationsInFlight.get(operation.operationId) === execution) {
          remoteOperationsInFlight.delete(operation.operationId);
        }
      })
      .catch(() => {});
    return execution;
  }

  async function readCodexHistory(params, responseId, generation) {
    requireMethods(chatSessionStore, ["getSession"], "ChatSessionStore getSession");
    const session = chatSessionStore.getSession(params.sessionKey);
    if (!session) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    const runtimeSessionId = runtimeSessionIdOf(session);
    if (!["ready", "archived"].includes(session.status) || runtimeSessionId === null) {
      throw controllerError("CHAT_SESSION_NOT_READY", "ChatSession 尚未准备好读取历史");
    }
    const profile = profileForSession(session);
    if (profile.runtime !== "codex") {
      throw controllerError("BACKEND_NOT_READY", "Runtime native history import is unavailable");
    }
    assertSessionOwned(profile, session, runtimeSessionId);
    const runtimeHandle = await acquireRuntime(profile, session.workspace);
    const host = runtimeHandle?.host || runtimeHandle;
    fence(generation);
    requireMethods(host, ["threadRead"], "CodexHost threadRead");
    const runs = sessionRuns(session.sessionKey);
    let response;
    try {
      response = await host.threadRead({
        threadId: runtimeSessionId,
        includeTurns: true,
      });
      fence(generation);
    } catch (error) {
      fence(generation);
      // Codex 0.149 的新 thread 在第一个 turn/start 成功前不可 thread/read。
      // 仅当 durable Run 全部证明没有任何远端 turn 被接受时，才能把它视为
      // 空历史并放开首轮发送；已有 turn 或未知来源仍原样失败，避免隐藏数据。
      if (provesNoRemoteTurnWasAccepted(runs)) {
        return validateChatServiceResult("chat.history", {
          messages: [],
          nextCursor: null,
          hasMore: false,
        });
      }
      throw error;
    }
    const mapper = getHistoryMapper();
    // A scheduled turn lives in the same native thread. Filter by its durable
    // turn binding before pagination/fragmentation, never by prompt text.
    const hiddenTurns = new Set(
      runs
        .filter((run) => run.source === "proactive")
        .map((run) => run.runtimeTurnRef?.turnId)
        .filter(Boolean),
    );
    const visibleResponse =
      hiddenTurns.size && Array.isArray(response?.thread?.turns)
        ? {
            ...response,
            thread: {
              ...response.thread,
              turns: response.thread.turns.filter((turn) => !hiddenTurns.has(turn.id)),
            },
          }
        : response;
    const handle = mapper.validateCodexThreadRead(visibleResponse);
    let limit = params.limit;
    while (limit >= 1) {
      const page = mapper.createCodexChatHistoryPage(handle, {
        cursor: params.cursor,
        limit,
        registeredSecrets: Array.isArray(host.registeredSecrets) ? [...host.registeredSecrets] : [],
      });
      const adapted = adaptCodexChatHistoryPage(page, { runs });
      let result;
      try {
        result = validateChatServiceResult("chat.history", adapted);
      } catch (error) {
        if (error?.code !== "CHAT_RESPONSE_INVALID" || limit === 1) throw error;
        limit = Math.max(1, Math.floor(limit / 2));
        continue;
      }
      const frame = { id: responseId, ok: true, result };
      if (Buffer.byteLength(`${JSON.stringify(frame)}\n`, "utf8") <= MAX_FRAME_BYTES) return result;
      if (limit === 1) {
        throw controllerError("RESPONSE_TOO_LARGE", "Codex history 响应超过协议限制");
      }
      limit = Math.max(1, Math.floor(limit / 2));
    }
    throw controllerError("RESPONSE_TOO_LARGE", "Codex history 响应超过协议限制");
  }

  async function importCodexHistory(session, generation) {
    const profile = profileForSession(session);
    if (profile.runtime !== "codex") return false;
    const items = [];
    let cursor = null;
    const seen = new Set();
    for (let pageIndex = 0; pageIndex < 1_000; pageIndex += 1) {
      const page = await readCodexHistory(
        {
          sessionKey: session.sessionKey,
          cursor,
          limit: 100,
        },
        null,
        generation,
      );
      items.unshift(...page.messages);
      if (!page.hasMore) break;
      if (page.nextCursor === null || page.nextCursor === cursor || seen.has(page.nextCursor)) {
        throw controllerError("CHAT_HISTORY_CURSOR_INVALID", "Codex history migration 游标无效");
      }
      seen.add(page.nextCursor);
      cursor = page.nextCursor;
      if (pageIndex === 999) {
        throw controllerError("CHAT_HISTORY_CURSOR_INVALID", "Codex history migration 页数超限");
      }
    }
    transcriptStore.importHistoryItems({
      profileId: session.profileId,
      sessionId: session.id,
      items,
      runtimeRef:
        runtimeSessionIdOf(session) === null
          ? null
          : {
              runtime: profile.runtime,
              runtimeProfileId: profile.runtimeProfileId,
              runtimeAccountId: profile.runtimeAccountId,
              sessionId: runtimeSessionIdOf(session),
            },
    });
    return true;
  }

  function startupHistoryTarget({ sessionKey, startup }) {
    if (options.getReadableInstanceNonce?.() !== startup.instanceNonce || !transcriptStore) {
      throw controllerError("BACKEND_NOT_READY", "Service 正在恢复");
    }
    const session = chatSessionStore.getSession(sessionKey);
    const profile = session && productStore.getAgentProfile(session.profileId);
    if (
      !profile?.enabled ||
      profile.backendId !== startup.backendId ||
      profile.agentId !== startup.agentId ||
      !["ready", "draft"].includes(session.status) ||
      isInternalSession(sessionKey) ||
      options.getCodexDesktopSessionOrigin?.(sessionKey)?.source === "codex-desktop"
    ) {
      throw controllerError("BACKEND_NOT_READY", "会话归属尚未就绪");
    }
    const runtimeBindingId = session.runtimeBindingId ?? null;
    if (
      Object.hasOwn(startup, "profileId") &&
      (profile.id !== startup.profileId || runtimeBindingId !== startup.runtimeBindingId)
    ) {
      throw controllerError("TRANSCRIPT_SOURCE_CHANGED", "聊天记录来源已变化");
    }
    return { profileId: profile.id, runtimeBindingId };
  }

  async function readHistory(params, responseId, generation) {
    if (params.startup) startupHistoryTarget(params);
    const scopedRunId = params.auditRunId ?? params.cronReportRunId;
    if (scopedRunId) {
      const run = coordinator.getRun(scopedRunId);
      const session = chatSessionStore.getSession(params.sessionKey);
      if (
        !transcriptStore ||
        !session ||
        run?.source !== "cron" ||
        runSessionKey(run) !== session.sessionKey ||
        run.profileId !== session.profileId ||
        run.workspace !== session.workspace
      ) {
        throw controllerError("WORK_RUN_CONTROL_MISMATCH", "Cron 运行记录与会话归属不匹配");
      }
    }
    if (!transcriptStore) return readCodexHistory(params, responseId, generation);
    requireMethods(chatSessionStore, ["getSession"], "ChatSessionStore getSession");
    const session = chatSessionStore.getSession(params.sessionKey);
    if (!session) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (!params.auditRunId && isGroupCronSession(session.sessionKey)) {
      throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    }
    let events;
    if (!params.startup && typeof transcriptStore.ensureAndReadEventsView === "function") {
      events = transcriptStore.ensureAndReadEventsView(session.profileId, session.id);
    } else {
      if (!params.startup)
        transcriptStore.ensureSession({ profileId: session.profileId, sessionId: session.id });
      events = readEvents(transcriptStore, session.profileId, session.id);
    }
    // An empty or legacy conversation may still need its greeting or a Runtime
    // import. Its ordinary reader resumes when the full roster is ready.
    if (params.startup && events.length === 0)
      throw controllerError("BACKEND_NOT_READY", "正在准备会话历史");
    if (
      events.length === 0 &&
      ["ready", "archived"].includes(session.status) &&
      runtimeSessionIdOf(session) !== null
    ) {
      const profile = profileForSession(session);
      if (profile.runtime === "codex") {
        await importCodexHistory(session, generation);
        fence(generation);
        events = readEvents(transcriptStore, session.profileId, session.id);
      }
    }
    const position = transcriptHistoryPosition(params, cursorCodec);
    const workRunsVersion = coordinator.getWorkRunsVersion?.() ?? null;
    const canCachePage =
      !scopedRunId &&
      workRunsVersion !== null &&
      typeof transcriptStore.getIndexSnapshot === "function" &&
      typeof transcriptStore.isContextContentCurrent === "function";
    const transcriptSnapshot = canCachePage
      ? transcriptStore.getIndexSnapshot(session.profileId, session.id)
      : null;
    const pageCacheKey = canCachePage
      ? `${session.profileId}\0${session.id}\0${params.cursor ?? ""}\0${params.limit}`
      : null;
    if (pageCacheKey) {
      const cached = historyPageCache.get(pageCacheKey);
      if (
        cached &&
        cached.sessionRevision === session.revision &&
        cached.sourceIdentity === transcriptSnapshot.sourceIdentity &&
        cached.workRunsVersion === workRunsVersion &&
        cached.displayRefs.every((ref) =>
          transcriptStore.isContextContentCurrent(session.profileId, session.id, ref),
        ) &&
        cached.resultBodyBytes + Buffer.byteLength(JSON.stringify(responseId), "utf8") <=
          MAX_FRAME_BYTES
      ) {
        historyPageCache.delete(pageCacheKey);
        historyPageCache.set(pageCacheKey, cached);
        return cached.result;
      }
    }
    const usedDisplayRefs = [];
    let hasUncacheableProjection = false;
    const readRun = (runId) =>
      coordinator.getRunReadOnly ? coordinator.getRunReadOnly(runId) : coordinator.getRun(runId);
    const isPublic = publicCronEventFilter((runId) => coordinator.getCronOutput?.(runId, events));
    let recoveryChecked = false,
      recoveryRunId;
    const getSummaryRecoveryRunId = () => {
      if (!recoveryChecked) {
        recoveryRunId = params.auditRunId ? null : coordinator.summaryRecoveryRunId?.(session);
        recoveryChecked = true;
      }
      return recoveryRunId;
    };
    const legacyToolProjector = createLegacyBorrowedToolProjector(options.paths);
    const page = (source, precedingEvent) =>
      paginateTranscriptEvents({
        params,
        responseId,
        cursorCodec,
        position,
        events: params.auditRunId
          ? source
          : withoutLegacyCompactionDuplicates(source, precedingEvent).filter(isPublic),
        resolveDisplay: (event) => {
          if (event.content?.displayRef) usedDisplayRefs.push(event.content.displayRef);
          return transcriptStore.displayEvent(session.profileId, session.id, event);
        },
        getBackgroundReportPages: (event) => {
          const pages = options.getBackgroundReportPages?.(session, event);
          if (pages?.length) hasUncacheableProjection = true;
          return pages;
        },
        projectLegacyTool: (event) => {
          const projected = legacyToolProjector(event);
          if (projected !== event) hasUncacheableProjection = true;
          return projected;
        },
        getRunSource: (runId) => readRun(runId)?.source,
        hasConfirmedSchedule: (runId) => {
          if (params.auditRunId || !options.hasConfirmedSchedule) return false;
          hasUncacheableProjection = true;
          const run = readRun(runId);
          return (
            isInterruptedReply(run?.status, run?.errorCode) &&
            options.hasConfirmedSchedule(run, session)
          );
        },
        hasConfirmedFollowUp: (runId) => {
          if (params.auditRunId || !options.hasConfirmedFollowUp) return false;
          hasUncacheableProjection = true;
          const run = readRun(runId);
          return (
            isInterruptedReply(run?.status, run?.errorCode) &&
            run.profileId === session.profileId &&
            run.sourceId === session.sessionKey &&
            options.hasConfirmedFollowUp(run)
          );
        },
        getSummaryRecoveryRunId,
        getRunUsage:
          !params.auditRunId && !isInternalSession(session.sessionKey) && options.getRunUsage
            ? (runId) => {
                try {
                  return options.getRunUsage(session.profileId, runId) ?? [];
                } catch {
                  return [];
                }
              }
            : undefined,
        getTurnTiming: (runId) => {
          const run = readRun(runId);
          if (
            !run ||
            run.profileId !== session.profileId ||
            runSessionKey(run) !== session.sessionKey ||
            !Number.isSafeInteger(run.createdAt) ||
            !Number.isSafeInteger(run.finishedAt) ||
            run.createdAt < 0 ||
            run.finishedAt < run.createdAt
          )
            return undefined;
          return { startedAt: run.createdAt, finishedAt: run.finishedAt };
        },
        getResponseMetadata: (runId) =>
          coordinator.getRunMessageMetadata?.(
            runId,
            { profileId: session.profileId, sessionKey: session.sessionKey },
            source,
          ),
      });
    const cacheAndReturn = (result) => {
      if (pageCacheKey && !hasUncacheableProjection) {
        const resultBodyBytes =
          Buffer.byteLength(`${JSON.stringify({ id: "", ok: true, result })}\n`, "utf8") - 2;
        historyPageCache.delete(pageCacheKey);
        historyPageCache.set(pageCacheKey, {
          sessionRevision: session.revision,
          sourceIdentity: transcriptSnapshot.sourceIdentity,
          workRunsVersion,
          displayRefs: usedDisplayRefs,
          resultBodyBytes,
          result,
        });
        while (historyPageCache.size > MAX_HISTORY_PAGE_CACHE) {
          historyPageCache.delete(historyPageCache.keys().next().value);
        }
      }
      return result;
    };
    if (scopedRunId) {
      // A report shares the Run index with audit, but still goes through
      // the public history filter and the ordinary message fragmenter.
      const own =
        transcriptStore.runEventsView?.(session.profileId, session.id, scopedRunId) ??
        events.filter((event) => event.runId === scopedRunId);
      return page(own);
    }
    const count = 2 * (params.limit + 1);
    if (events.length > count && transcriptStore.historyWindow) {
      const { start, end } = transcriptStore.historyWindow(
        session.profileId,
        session.id,
        position.beforeSeq,
        count,
      );
      if (start > 0 || end < events.length) {
        const window = events.slice(start, end);
        // Unbound plain text has no cross-page relationships. Unbound
        // interactions may share a request id, and a retry in a later Run
        // may dismiss a compaction timeout in this window.
        const needsFullHistory = window.some(
          (event) =>
            (event.kind === "error" && event.content?.errorCode === "PRODUCT_COMPACTION_TIMEOUT") ||
            (!event.runId &&
              !(
                (event.kind === "user" || event.kind === "assistant") &&
                typeof event.content?.text === "string" &&
                (event.content.transcriptType == null || event.content.transcriptType === "text")
              )),
        );
        if (!needsFullHistory) {
          const result = page(window, events[start - 1]);
          // Only a real visible lookahead proves that another page exists.
          if (result.hasMore || start === 0) return cacheAndReturn(result);
          usedDisplayRefs.length = 0;
          hasUncacheableProjection = false;
        }
      }
    }
    return cacheAndReturn(page(events));
  }

  function enabledProfile(profileId) {
    const profile = productStore.getAgentProfile(profileId);
    if (!profile) throw controllerError("UNKNOWN_AGENT_PROFILE", "AgentProfile 不存在");
    if (!profile.enabled) throw controllerError("AGENT_PROFILE_DISABLED", "AgentProfile 已停用");
    return profile;
  }

  function resolveWorkspace(profile, requested) {
    return resolveProfileWorkspace({ paths: options.paths, profile, requested });
  }

  async function setSessionModel(params, generation) {
    requireMethods(chatSessionStore, ["getSession", "setModelOverride"], "ChatSessionStore model");
    if (typeof options.listProfileModels !== "function") {
      throw controllerError("BACKEND_NOT_READY", "Agent model catalog 不可用");
    }
    const session = chatSessionStore.getSession(params.sessionKey);
    if (!session) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    const profile = enabledProfile(session.profileId);
    const settingsBindingId = session.nextRuntimeSelection?.bindingId ?? session.runtimeBindingId;
    const runtime =
      productStore.getAgentRuntimeBinding?.(profile.id, settingsBindingId)?.runtime ??
      profile.runtime;

    let cursor = null;
    const cursors = new Set();
    let model;
    try {
      for (let pageIndex = 0; pageIndex < 32; pageIndex += 1) {
        const listModels =
          settingsBindingId && options.listBindingModels
            ? options.listBindingModels
            : options.listProfileModels;
        const page = await listModels({
          profileId: session.profileId,
          ...(settingsBindingId && options.listBindingModels
            ? { bindingId: settingsBindingId }
            : {}),
          cursor,
          limit: 100,
        });
        fence(generation);
        // This older endpoint selects from the Binding's default model source.
        model = page.models.find(
          (item) => matchesRuntimeModel(runtime, params.model, item) && !item.modelProviderRef,
        );
        if (model) break;
        if (!page.hasMore) break;
        if (
          page.nextCursor === null ||
          page.nextCursor === cursor ||
          cursors.has(page.nextCursor)
        ) {
          throw controllerError("BACKEND_NOT_READY", "Agent model catalog 游标无效");
        }
        cursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
    } catch (error) {
      if (error?.code === "THREAD_ACTIVE_TURN_CONFLICT") throw error;
      if (error?.code === "PROFILE_MODEL_NOT_AVAILABLE") {
        throw controllerError("CHAT_SESSION_MODEL_NOT_AVAILABLE", "该模型不在当前账号目录中");
      }
      if (error?.code === "BACKEND_NOT_READY") throw error;
      throw controllerError("BACKEND_NOT_READY", "无法读取当前 Agent 的模型目录");
    }
    if (!model) {
      throw controllerError("CHAT_SESSION_MODEL_NOT_AVAILABLE", "该模型不在当前账号目录中");
    }
    fence(generation);
    const current = chatSessionStore.getSession(params.sessionKey);
    if (
      !current ||
      current.runtimeBindingId !== session.runtimeBindingId ||
      current.revision !== session.revision
    ) {
      throw controllerError("CHAT_SESSION_NOT_READY", "会话已变化，请重试");
    }
    const modelSettings = settingsForModelSwitch(current, model.capabilities);
    return {
      session: chatSessionStore.setModelOverride(params.sessionKey, model.id, modelSettings),
    };
  }

  async function setSessionSettings(params, generation) {
    requireMethods(
      chatSessionStore,
      ["getSession", "setModelSettings"],
      "ChatSessionStore settings",
    );
    const initial = chatSessionStore.getSession(params.sessionKey);
    if (!initial) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    const initialDefaults = initial.nextRuntimeSelection;
    const settingsBindingId = initialDefaults?.bindingId ?? initial.runtimeBindingId;
    const profile = profileForSession({ ...initial, runtimeBindingId: settingsBindingId });
    // Mutable conversation defaults apply when the next run captures its
    // execution contract, including while the current run awaits approval.
    if (typeof options.listProfileModels !== "function")
      throw controllerError("BACKEND_NOT_READY", "模型目录不可用");
    const providerSelection = initialDefaults
      ? initialDefaults.modelProviderRef
      : initial.modelProviderRef;
    const providerRef = codexSessionProvider.resolveProviderSelection(
      productStore,
      profile,
      providerSelection,
    );
    const route = codexSessionProvider.applyProviderRef(productStore, profile, providerRef);
    const catalogSource = codexSessionProvider.selectionForProviderRef(
      productStore,
      profile,
      providerRef,
    );
    const sourceRevision =
      providerRef === null ? null : productStore.getModelProviderRevision?.(providerRef);
    const selected =
      (initialDefaults ? initialDefaults.model : initial.modelOverride) ?? route.defaultModel;
    let model,
      cursor = null;
    const cursors = new Set();
    for (let pageIndex = 0; pageIndex < 32; pageIndex++) {
      const listModels =
        settingsBindingId && options.listBindingModels
          ? options.listBindingModels
          : options.listProfileModels;
      const page = await listModels({
        profileId: profile.id,
        cursor,
        limit: 100,
        ...(settingsBindingId && options.listBindingModels ? { bindingId: settingsBindingId } : {}),
      });
      fence(generation);
      model = page.models.find(
        (item) =>
          (item.modelProviderRef ?? null) === catalogSource &&
          (selected
            ? matchesRuntimeModel(route.runtime, selected, item)
            : item.isDefault || catalogSource === codexSessionProvider.CHATGPT_SELECTION),
      );
      if (model || !page.hasMore) break;
      if (!page.nextCursor || cursors.has(page.nextCursor))
        throw controllerError("BACKEND_NOT_READY", "模型目录游标无效");
      cursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
    if (!model) throw controllerError("CHAT_SESSION_MODEL_NOT_AVAILABLE", "当前模型不在目录中");
    const current = chatSessionStore.getSession(params.sessionKey);
    const currentProfile = profileForSession({ ...initial, runtimeBindingId: settingsBindingId });
    if (
      !current ||
      current.runtimeBindingId !== initial.runtimeBindingId ||
      current.revision !== initial.revision ||
      current.modelOverride !== initial.modelOverride ||
      currentProfile.defaultModel !== profile.defaultModel ||
      currentProfile.providerRef !== profile.providerRef ||
      currentProfile.selectedBindingId !== profile.selectedBindingId ||
      (providerRef !== null &&
        productStore.getModelProviderRevision?.(providerRef) !== sourceRevision)
    ) {
      throw controllerError("CHAT_SESSION_NOT_READY", "模型已变化，请重试");
    }
    const settings = {
      thinkingLevel: null,
      serviceTier: null,
      ...(current.nextRuntimeSelection?.modelSettings ?? current.modelSettings),
    };
    const caps = model.capabilities;
    if (Object.hasOwn(params.patch, "thinkingLevel")) {
      const level = params.patch.thinkingLevel;
      if (level !== null && !caps?.thinkingOptions.includes(level)) {
        throw controllerError("CHAT_SESSION_MODEL_SETTINGS_INVALID", "思考强度不可用");
      }
      settings.thinkingLevel = level;
    }
    if (Object.hasOwn(params.patch, "fastMode")) {
      if (params.patch.fastMode && !caps?.fastTier) {
        throw controllerError("CHAT_SESSION_MODEL_SETTINGS_INVALID", "快速模式不可用");
      }
      settings.serviceTier = params.patch.fastMode ? caps.fastTier : null;
    }
    return { session: chatSessionStore.setModelSettings(params.sessionKey, settings) };
  }

  function searchChat(params, generation) {
    enabledProfile(params.profileId);
    if (!transcriptStore) throw controllerError("BACKEND_NOT_READY", "本地聊天记录不可用");
    const sessions = (
      chatSessionStore.listProfileSessions?.(params.profileId) ?? chatSessionStore.listSessions()
    )
      .filter(
        (session) =>
          session.profileId === params.profileId &&
          !["archived", "delete_pending"].includes(session.status) &&
          !isInternalSession(session.sessionKey) &&
          !chatSessionStore.isCompanionSession?.(session.sessionKey),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const results = [],
      needle = params.query.trim().toLocaleLowerCase();
    // Bound work on the service's main loop and return an explicit partial flag.
    const deadline = Date.now() + 1500;
    for (const session of sessions) {
      fence(generation);
      if (Date.now() > deadline) return { results, truncated: true };
      const events = readEvents(transcriptStore, session.profileId, session.id);
      const isPublic = publicCronEventFilter((runId) => coordinator.getCronOutput?.(runId, events));
      for (let index = events.length - 1; index >= 0; index--) {
        if (Date.now() > deadline) return { results, truncated: true };
        const event = events[index];
        if (!["user", "assistant"].includes(event.kind) && !event.content?.historyItem) continue;
        // Native messages without files have one searchable text part. A
        // miss needs no display DTO or Run lookup. Hits still pass both
        // visibility checks, including hidden continuations in the mapper.
        const nativeText =
          event.content?.historyItem || event.content?.attachments
            ? null
            : transcriptMessageText(event);
        let match = nativeText?.toLocaleLowerCase().indexOf(needle);
        if (match === -1 || !isPublic(event)) continue;
        const item = transcriptHistoryItem(event),
          message = item?.payload?.message;
        if (!message || !["user", "assistant"].includes(message.role)) continue;
        const text =
          nativeText ??
          [
            ...(message.content || [])
              .filter((part) => part.type === "text")
              .map((part) => part.text),
            ...(event.content?.attachments || []).map((file) => file.name),
          ].join("\n");
        match ??= text.toLocaleLowerCase().indexOf(needle);
        if (match < 0) continue;
        if (results.length === params.limit) return { results, truncated: true };
        results.push({
          sessionKey: session.sessionKey,
          messageId: message.id || item.id,
          role: message.role,
          ts: item.createdAt,
          snippet: searchSnippet(text, match),
        });
      }
    }
    return { results, truncated: false };
  }

  function setSessionPermission(params, generation) {
    requireMethods(
      chatSessionStore,
      ["getSession", "setPermissionMode"],
      "ChatSessionStore permission",
    );
    const session = chatSessionStore.getSession(params.sessionKey);
    if (!session) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    const profile = profileForSession({
      ...session,
      runtimeBindingId: session.nextRuntimeSelection?.bindingId ?? session.runtimeBindingId,
    });
    resolveRuntimePermissionMode(profile.runtime || "codex", params.mode, profile.permissionPolicy);
    fence(generation);
    return { session: chatSessionStore.setPermissionMode(params.sessionKey, params.mode) };
  }

  async function listRuntimeCommands(params, generation) {
    requireMethods(chatSessionStore, ["getSession"], "ChatSessionStore getSession");
    const session = chatSessionStore.getSession(params.sessionKey);
    if (!session) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (session.status === "delete_pending") {
      throw controllerError("CHAT_SESSION_NOT_READY", "ChatSession 当前不可读取命令目录");
    }
    const profile = profileForSession(session);
    const runtimeSessionId = runtimeSessionIdOf(session);
    if (runtimeSessionId !== null) assertSessionOwned(profile, session, runtimeSessionId);
    const local =
      options.memoryCommands &&
      ["draft", "binding", "ready"].includes(session.status) &&
      !chatSessionStore.getCronSessionOrigin?.(params.sessionKey)
        ? [options.memoryCommands.descriptor()]
        : [];
    const localCatalog = () => {
      fence(generation);
      options.memoryCommands.scope(params.sessionKey, () => fence(generation)).assertCurrent();
      return { supported: true, reason: null, commands: local };
    };
    try {
      const runtimeHandle = await acquireRuntime(profile, session.workspace);
      fence(generation);
      if (runtimeHandle.capabilities?.["commands.list"] !== true) {
        return local.length
          ? localCatalog()
          : { supported: false, reason: "当前 Agent Runtime 未提供原生命令目录", commands: [] };
      }
      requireMethods(runtimeHandle, ["commandsList"], "RuntimeHandle commandsList");
      const validated = validateChatServiceResult(
        "chat.command.list",
        await runtimeHandle.commandsList({
          sessionId: runtimeSessionId,
          cwd: session.workspace,
        }),
      );
      const result = {
        ...validated,
        commands: validated.commands.map(
          ({ allowWhileRunning: _unsupported, ...command }) => command,
        ),
      };
      fence(generation);
      if (!local.length) return result;
      // Product's command owns its name even if a Runtime advertises an alias.
      const remote = result.commands.filter(
        (command) => ![command.name, ...command.aliases].includes("active-memory"),
      );
      return { ...localCatalog(), commands: [...local, ...remote.slice(0, 256 - local.length)] };
    } catch (error) {
      fence(generation);
      if (local.length) return localCatalog();
      throw error;
    }
  }

  async function executeRuntimeCommand(params, generation) {
    requireMethods(chatSessionStore, ["getSession"], "ChatSessionStore getSession");
    const session = chatSessionStore.getSession(params.sessionKey);
    if (!session) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (options.memoryCommands && activeMemoryCommand.isCommand(params.text)) {
      // This Product command must remain usable while the main Runtime is busy
      // or unavailable. Global writes are proposals consumed by Core's facade.
      const result = await options.memoryCommands.execute(params, {
        assertCurrent: () => fence(generation),
      });
      fence(generation);
      return { kind: "output", text: result.text, warning: null };
    }
    if (!["draft", "ready"].includes(session.status)) {
      throw controllerError("CHAT_SESSION_NOT_READY", "ChatSession 当前不可执行原生命令");
    }
    if (
      sessionRuns(session.sessionKey).some((run) =>
        ["queued", "starting", "running", "waiting_approval", "waiting_input"].includes(run.status),
      )
    ) {
      throw controllerError("THREAD_ACTIVE_TURN_CONFLICT", "ChatSession 已有待执行任务");
    }
    if (/^\/compact\s*$/u.test(params.text.trim())) {
      // The typed handoff lets chat.send own the one operation, stream and
      // terminal history. Starting a run here leaves the composer with only a
      // local acknowledgement and no subscription to its real completion.
      // Coordinator still validates manual compaction when that send arrives.
      return { kind: "send", text: "/compact", warning: null };
    }
    const profile = profileForSession(session);
    const runtimeSessionId = runtimeSessionIdOf(session);
    if (runtimeSessionId !== null) assertSessionOwned(profile, session, runtimeSessionId);
    const runtimeHandle = await acquireRuntime(profile, session.workspace);
    fence(generation);
    if (runtimeHandle.capabilities?.["commands.execute"] !== true) {
      throw controllerError(
        "RUNTIME_CAPABILITY_UNSUPPORTED",
        "The bound Runtime does not support native commands",
      );
    }
    requireMethods(runtimeHandle, ["commandExecute"], "RuntimeHandle commandExecute");
    const result = await runtimeHandle.commandExecute({
      sessionId: runtimeSessionId,
      cwd: session.workspace,
      text: params.text,
    });
    fence(generation);
    return result;
  }

  async function handleImpl(method, rawParams, responseId, generation) {
    if (
      ["chat.send", "chat.send.accept"].includes(method) &&
      rawParams &&
      Object.hasOwn(rawParams, "pluginSelection")
    ) {
      throw controllerError("PLUGIN_PLATFORM_RETIRED", "旧插件选择已停用，请重新选择连接器账号");
    }
    if (!IMPLEMENTED_METHODS.has(method)) {
      throw controllerError("UNKNOWN_METHOD", `Chat Service 方法尚未接线: ${String(method)}`);
    }
    const params = validateChatServiceParams(method, rawParams);
    let result;
    if (method === "profile.list") {
      const profiles = productStore
        .listAgentProfiles()
        .filter((profile) => profile.backendId === params.backendId)
        .filter((profile) => !params.enabledOnly || profile.enabled);
      return paginateChatServiceItems({
        method,
        params,
        responseId,
        cursorCodec,
        entries: stableEntries(profiles, (profile) => profile.id),
      });
    }
    if (method === "chat.session.list") {
      const sessions = (
        chatSessionStore.listProfileSessions?.(params.profileId) ??
        chatSessionStore.listSessions().filter((session) => session.profileId === params.profileId)
      ).filter(
        (session) =>
          (params.includeArchived || session.status !== "archived") &&
          !isInternalSession(session.sessionKey),
      );
      const project = (selected, contextOptions) =>
        selected.map((before) => {
          const session = chatSessionStore.getSession(before.sessionKey);
          if (
            !session ||
            session.id !== before.id ||
            session.profileId !== params.profileId ||
            session.revision !== before.revision ||
            isInternalSession(session.sessionKey)
          ) {
            throw controllerError("CHAT_SESSION_REVISION_CONFLICT", "读取期间会话列表已变化");
          }
          const origin = chatSessionStore.getCronSessionOrigin?.(session.sessionKey);
          const title =
            transcriptStore?.getSessionDerivedTitle(session.profileId, session.id) ?? null;
          let cronTitle = null;
          if (origin) {
            try {
              cronTitle = options.getCronJobName?.(origin.cronJobId) || null;
            } catch {}
          }
          return {
            ...session,
            ...(options.getRuntimeContext?.(session, contextOptions) || {}),
            ...(options.getCodexDesktopSessionOrigin?.(session.sessionKey) || {}),
            ...(inspiration()?.sessionOrigin(session.sessionKey) || {}),
            ...(origin || {}),
            ...(options.getProactiveSessionOrigin?.(session.sessionKey) || {}),
            ...(chatSessionStore.isCompanionSession?.(session.sessionKey)
              ? { source: "companion" }
              : {}),
            derivedTitle: origin
              ? `Cron · ${cronTitle || title || origin.cronJobId.slice(0, 8)}`
              : title,
          };
        });
      return paginateChatServiceItems({
        method,
        params,
        responseId,
        cursorCodec,
        entries: stableEntries(sessions, (session) => session.sessionKey),
        projectPage: (selected) =>
          options.withRuntimeContextReadView
            ? options.withRuntimeContextReadView(params.profileId, selected, (contextOptions) =>
                project(selected, contextOptions),
              )
            : project(selected),
      });
    }
    if (method === "chat.session.create") {
      const profile = enabledProfile(params.profileId);
      const previous =
        params.workspace == null && chatSessionStore.getCreateOperation?.(params.operationId);
      const legacyWorkspace =
        previous &&
        previous.profileId === profile.id &&
        (previous.workspace ===
          managedChatWorkspace(agentWorkspaceRoot(options.paths, profile.id), params.operationId) ||
          previous.workspace === profile.defaultCwd)
          ? previous.workspace
          : null;
      const session = chatSessionStore.createSession({
        operationId: params.operationId,
        profileId: params.profileId,
        permissionMode: require("./runtime-permission-modes").initialRuntimePermissionMode(
          profile.runtime || "codex",
        ),
        workspace: resolveProfileWorkspace({
          paths: options.paths,
          profile,
          requested: params.workspace ?? legacyWorkspace,
          sessionOperationId: params.operationId,
        }),
        createdAt: params.createdAt,
        ...(params.parentSessionKey ? { parentSessionKey: params.parentSessionKey } : {}),
      });
      if (transcriptStore)
        transcriptStore.ensureSession({
          profileId: session.profileId,
          sessionId: session.id,
        });
      // Opening a new conversation ends the Agent's others (memory excerpts).
      try {
        options.onSessionCreated?.(session);
      } catch {}
      result = { session };
    } else if (method === "chat.session.model.set" || method === "chat.session.settings.set") {
      const update = method === "chat.session.model.set" ? setSessionModel : setSessionSettings;
      const change = () => update(params, generation);
      result = await (coordinator.trackSessionSelectionWrite?.(params.sessionKey, change) ??
        change());
    } else if (method === "chat.search") {
      result = searchChat(params, generation);
    } else if (method === "chat.session.permission.set") {
      result = setSessionPermission(params, generation);
    } else if (
      ["chat.session.rename", "chat.session.archive", "chat.session.delete"].includes(method)
    ) {
      return method !== "chat.session.rename" &&
        typeof coordinator.withChatSessionRemoval === "function"
        ? coordinator.withChatSessionRemoval(params.sessionKey, () =>
            runRemoteOperation(method, params, generation),
          )
        : runRemoteOperation(method, params, generation);
    } else if (method === "chat.history.target") {
      result = startupHistoryTarget(params);
    } else if (method === "chat.history") {
      return readHistory(params, responseId, generation);
    } else if (method === "chat.continuation.group.get") {
      const session = chatSessionStore.getSession(params.sessionKey);
      result = {
        target: session
          ? (options.getGroupContinuation?.(session, params.answerEventId) ?? null)
          : null,
      };
    } else if (method === "chat.command.list") {
      result = await listRuntimeCommands(params, generation);
    } else if (method === "chat.command.exec") {
      result = await executeRuntimeCommand(params, generation);
    } else if (method === "chat.operation.reconcile") {
      // Inspiration has its own durable admission store; never apply chat Inbox
      // absence to that execution domain.
      result = inspiration()?.sessionOrigin(params.sessionKey)
        ? { status: "unresolved", run: null }
        : await coordinator.reconcileChatOperation(params);
      if (result.status === "found") {
        const session = chatSessionStore.getSession(params.sessionKey),
          run = result.run;
        if (
          !session ||
          !run ||
          run.source !== "chat" ||
          run.sourceId !== params.sessionKey ||
          run.profileId !== session.profileId ||
          run.idempotencyKey !== `shoggoth:chat-send:${params.operationId}`
        ) {
          throw controllerError("CHAT_RESPONSE_INVALID", "Chat operation Run identity 不匹配");
        }
      }
      if (result.status === "accepted") {
        if (
          result.receipt.operationId !== params.operationId ||
          result.receipt.sessionKey !== params.sessionKey
        ) {
          throw controllerError("CHAT_RESPONSE_INVALID", "Chat acceptance identity 不匹配");
        }
        if (!params.includeAcceptance) result = { status: "unresolved", run: null };
      }
    } else if (method === "chat.operation.get") {
      requireMethods(chatSessionStore, ["getSession"], "ChatSessionStore getSession");
      const session = chatSessionStore.getSession(params.sessionKey);
      if (!session) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
      const origin = inspiration()?.sessionOrigin(params.sessionKey);
      const run = origin
        ? inspiration().getSessionRunByOperation(params.operationId, params.sessionKey)
        : coordinator.getChatRunByOperation(params.operationId, params.sessionKey, {
            requireUserProjection: true,
          });
      if (
        run &&
        (run.source !== (origin ? "inspiration" : "chat") ||
          run.sourceId !== (origin ? origin.inspirationId : params.sessionKey) ||
          run.profileId !== session.profileId ||
          (origin && run.workspace !== session.workspace) ||
          run.idempotencyKey !==
            (origin
              ? `inspiration:${params.operationId}`
              : `shoggoth:chat-send:${params.operationId}`))
      ) {
        throw controllerError("CHAT_RESPONSE_INVALID", "Chat operation Run identity 不匹配");
      }
      const acceptance =
        !run && !origin && params.includeAcceptance
          ? coordinator.getChatAcceptance?.(params.operationId, params.sessionKey)
          : null;
      result = acceptance
        ? { status: "accepted", run: null, receipt: acceptance }
        : { status: run ? "found" : "unresolved", run: run || null };
    } else if (method === "chat.send.cancel") {
      result = await coordinator.cancelChatAcceptance(params);
      fence(generation);
      if (result.operationId !== params.operationId || result.sessionKey !== params.sessionKey) {
        throw controllerError("CHAT_RESPONSE_INVALID", "Coordinator receipt identity 不匹配");
      }
    } else if (method === "chat.send" || method === "chat.send.accept") {
      requireMethods(chatSessionStore, ["getSession"], "ChatSessionStore getSession");
      const session = chatSessionStore.getSession(params.sessionKey);
      if (!session) throw controllerError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
      const origin = inspiration()?.sessionOrigin(params.sessionKey);
      const sendInput = {
        operationId: params.operationId,
        sessionKey: params.sessionKey,
        prompt: params.prompt,
        ...(params.expectedModel ? { expectedModel: params.expectedModel } : {}),
        ...(params.attachments?.length ? { attachments: params.attachments } : {}),
        ...(params.connectorSelection !== undefined
          ? { connectorSelection: params.connectorSelection }
          : {}),
      };
      if (method === "chat.send.accept") {
        if (origin) throw controllerError("CHAT_SESSION_NOT_READY", "此会话使用领域任务接收协议");
        result = validateChatServiceResult(
          method,
          await coordinator.send(sendInput, { acceptanceOnly: true }),
        );
        fence(generation);
        if (result.operationId !== params.operationId || result.sessionKey !== params.sessionKey) {
          throw controllerError("CHAT_RESPONSE_INVALID", "Coordinator receipt identity 不匹配");
        }
        return result;
      }
      result = validateChatServiceResult(
        method,
        await (origin ? inspiration().sendFromSession(sendInput) : coordinator.send(sendInput)),
      );
      fence(generation);
      if (
        runSessionKey(result.run) !== params.sessionKey ||
        result.run.idempotencyKey !==
          (origin
            ? `inspiration:${params.operationId}`
            : `shoggoth:chat-send:${params.operationId}`) ||
        result.run.profileId !== session.profileId
      ) {
        throw controllerError("CHAT_RESPONSE_INVALID", "Coordinator send Run identity 不匹配");
      }
    } else if (method === "chat.steer") {
      requireMethods(coordinator, ["steer"], "WorkRunCoordinator steer");
      result = validateChatServiceResult(
        method,
        await coordinator.steer({
          operationId: params.operationId,
          sessionKey: params.sessionKey,
          runId: params.runId,
          message: params.message,
        }),
      );
      fence(generation);
      if (params.runId !== null && result.runId !== params.runId) {
        throw controllerError("CHAT_RESPONSE_INVALID", "Coordinator steer Run identity 不匹配");
      }
    } else if (method === "chat.abort") {
      requireMethods(coordinator, ["abort"], "WorkRunCoordinator abort");
      const run = await coordinator.abort({
        operationId: params.operationId,
        sessionKey: params.sessionKey,
        runId: params.runId,
      });
      fence(generation);
      result = validateChatServiceResult(method, { run });
      if (
        result.run !== null &&
        (runSessionKey(result.run) !== params.sessionKey ||
          (params.runId !== null && result.run.id !== params.runId))
      ) {
        throw controllerError("CHAT_RESPONSE_INVALID", "Coordinator abort Run identity 不匹配");
      }
    } else if (method === "run.list") {
      const query = {};
      if (params.profileId !== null) query.profileId = params.profileId;
      if (params.status !== null) query.status = params.status;
      if (params.scope) {
        const { backendId, source, sinceMs, activeOnly } = params.scope;
        query.profileIds = new Set(
          productStore
            .listAgentProfiles()
            .filter((profile) => profile.backendId === backendId)
            .map((profile) => profile.id),
        );
        query.source = source;
        query.sinceMs = sinceMs;
        query.activeOnly = activeOnly;
      }
      const runs =
        params.sessionKey !== null
          ? sessionRuns(params.sessionKey, query).filter((run) => run.source !== "proactive")
          : coordinator.listRuns(query);
      return paginateChatServiceItems({
        method,
        params,
        responseId,
        cursorCodec,
        entries: stableEntries(runs, (run) => run.id),
      });
    } else if (method === "run.get") {
      const run = coordinator.getRun(params.runId);
      if (!run) throw controllerError("WORK_RUN_NOT_FOUND", "WorkRun 不存在");
      result = { run };
      if (params.includeUsage) {
        const usage = runUsageBreakdown(options.getRunUsage, run.profileId, run.id);
        if (usage) result.usageBreakdown = usage;
      }
    } else if (method === "run.subscribe") {
      const subscription = coordinator.subscribeRun(
        params.runId,
        { streamId: params.streamId, afterSeq: params.afterSeq },
        () => {},
      );
      try {
        return paginateRunSubscription({ params, subscription, responseId });
      } finally {
        subscription.unsubscribe();
      }
    } else if (method === "run.approval.respond") {
      requireMethods(coordinator, ["respondApproval"], "WorkRunCoordinator approval");
      result = validateChatServiceResult(
        method,
        await coordinator.respondApproval({
          operationId: params.operationId,
          runId: params.runId,
          requestId: params.requestId,
          choice: params.choice,
        }),
      );
      fence(generation);
      if (result.requestId !== params.requestId || result.run.id !== params.runId) {
        throw controllerError("CHAT_RESPONSE_INVALID", "Coordinator approval identity 不匹配");
      }
    } else if (method === "run.input.respond") {
      requireMethods(coordinator, ["respondInput"], "WorkRunCoordinator input");
      result = validateChatServiceResult(
        method,
        await coordinator.respondInput({
          operationId: params.operationId,
          runId: params.runId,
          requestId: params.requestId,
          action: params.action,
          answers: params.answers,
        }),
      );
      fence(generation);
      if (result.requestId !== params.requestId || result.run.id !== params.runId) {
        throw controllerError("CHAT_RESPONSE_INVALID", "Coordinator input identity 不匹配");
      }
    }
    return validateChatServiceResult(method, result);
  }

  async function handle(method, rawParams, responseId = null) {
    if (lifecycleState !== "open") throw lifecycleError();
    const generation = lifecycleGeneration;
    const task = handleImpl(method, rawParams, responseId, generation);
    inFlight.add(task);
    try {
      return await task;
    } finally {
      inFlight.delete(task);
    }
  }

  async function ensureDefaultSessions({ profileIds = null } = {}) {
    const profiles = productStore
      .listAgentProfiles()
      .filter(
        (profile) => profile.enabled && (profileIds === null || profileIds.includes(profile.id)),
      );
    for (const profile of profiles) {
      const main = options.ensureMainSession?.(profile.id);
      if (main) {
        if (typeof transcriptStore?.registerExistingSession === "function") {
          transcriptStore.registerExistingSession({
            profileId: main.profileId,
            sessionId: main.id,
          });
        } else {
          transcriptStore?.ensureSession({ profileId: main.profileId, sessionId: main.id });
        }
        coordinator.adoptIdleChatWorkspace?.(main);
        continue;
      }
      // 只有群内部会话或陪伴会话时，Agent 仍需要一个可见的默认私聊。
      const hasSession = (
        chatSessionStore.listProfileSessions?.(profile.id) ?? chatSessionStore.listSessions()
      ).some(
        (session) =>
          session.profileId === profile.id &&
          !isInternalSession(session.sessionKey) &&
          !chatSessionStore.isCompanionSession?.(session.sessionKey),
      );
      if (hasSession) continue;
      const time = now();
      const operationId = `default-session-${randomUUID()}`;
      const session = chatSessionStore.createSession({
        operationId,
        profileId: profile.id,
        permissionMode: require("./runtime-permission-modes").initialRuntimePermissionMode(
          profile.runtime || "codex",
        ),
        workspace: resolveProfileWorkspace({
          paths: options.paths,
          profile,
          requested: null,
          sessionOperationId: operationId,
        }),
        createdAt: time,
      });
      if (transcriptStore)
        transcriptStore.ensureSession({
          profileId: session.profileId,
          sessionId: session.id,
        });
    }
  }

  // A new Agent opens its default conversation with fixed greeting text. It is
  // a normal assistant message, so the next turn's model context includes it.
  // `settled` also covers Agents already in use, which never get a greeting.
  function ensureGreetings({ profileIds, textFor }) {
    requireMethods(chatSessionStore, ["listSessions", "touchSession"], "ChatSessionStore greeting");
    const greeted = [];
    const settled = [];
    if (!transcriptStore) return { greeted, settled };
    for (const profileId of profileIds) {
      const profile = productStore.getAgentProfile(profileId);
      const sessions =
        chatSessionStore.listProfileSessions?.(profileId) ??
        chatSessionStore.listSessions().filter((session) => session.profileId === profileId);
      if (!profile?.enabled || sessions.length === 0) continue;
      const [session] = sessions;
      if (sessions.length === 1 && session.status !== "archived") {
        const manifest = transcriptStore.ensureSession({ profileId, sessionId: session.id });
        if (
          (manifest?.eventCount ?? transcriptStore.listEvents(profileId, session.id).length) === 0
        ) {
          const occurredAt = now();
          transcriptStore.appendEvent({
            profileId,
            sessionId: session.id,
            id: "agent-greeting",
            runId: null,
            kind: "assistant",
            occurredAt,
            contextExcluded: false,
            content: { text: textFor(profile) },
          });
          chatSessionStore.touchSession(session.sessionKey, occurredAt);
          greeted.push(profileId);
        }
      }
      settled.push(profileId);
    }
    return { greeted, settled };
  }

  function open() {
    if (lifecycleState === "open") return Promise.resolve(api);
    if (lifecycleState === "opening") return openPromise;
    if (lifecycleState === "closing") {
      return Promise.reject(
        controllerError("SERVICE_UNAVAILABLE", "ChatServiceController 正在关闭"),
      );
    }
    lifecycleState = "opening";
    const generation = ++lifecycleGeneration;
    const current = (async () => {
      requireMethods(
        chatSessionStore,
        ["listPendingRemoteOperations"],
        "ChatSessionStore pending remote recovery",
      );
      for (const operation of chatSessionStore.listPendingRemoteOperations()) {
        const method = `chat.session.${operation.kind}`;
        const params = {
          operationId: operation.operationId,
          sessionKey: operation.sessionKey,
          createdAt: operation.createdAt,
          ...(operation.kind === "rename" ? { title: operation.title } : {}),
        };
        try {
          await runRemoteOperation(method, params, generation);
        } catch (error) {
          // A Runtime that rejects one replayed rename/archive/delete must not
          // keep the chat plane (and Service startup) closed. The operation
          // stays pending for the next open; local commit uncertainty and
          // lifecycle changes still stop this open.
          if (error?.code === "CHAT_SESSION_COMMIT_UNCERTAIN") throw error;
          fence(generation);
          console.error(
            `[agent-service] pending chat session ${operation.kind} replay deferred: ${
              typeof error?.code === "string" ? error.code : "UNKNOWN"
            }`,
          );
        }
        fence(generation);
      }
      await ensureDefaultSessions();
      fence(generation);
      lifecycleState = "open";
      return api;
    })();
    openPromise = current;
    void current.then(
      () => {
        if (openPromise === current) openPromise = null;
      },
      () => {
        if (openPromise === current) openPromise = null;
        if (lifecycleGeneration === generation && lifecycleState === "opening") {
          lifecycleState = "closed";
        }
      },
    );
    return current;
  }

  function close() {
    if (["constructed", "closed"].includes(lifecycleState)) return Promise.resolve();
    if (lifecycleState === "closing") return closePromise;
    const pendingOpen = lifecycleState === "opening" ? openPromise : null;
    lifecycleState = "closing";
    lifecycleGeneration += 1;
    const current = (async () => {
      if (pendingOpen) await pendingOpen.catch(() => {});
      await Promise.allSettled([...inFlight]);
      historyPageCache.clear();
      lifecycleState = "closed";
    })();
    closePromise = current;
    void current.finally(() => {
      if (closePromise === current) closePromise = null;
    });
    return current;
  }

  const api = Object.freeze({ handle, open, close, ensureDefaultSessions, ensureGreetings });
  return api;
}

module.exports = {
  createChatServiceController,
  resolveProfileWorkspace,
  transcriptHistoryItem,
  paginateTranscriptEvents,
  withoutLegacyCompactionDuplicates,
  transcriptHistoryPosition,
};
