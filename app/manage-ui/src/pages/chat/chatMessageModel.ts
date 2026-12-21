// Extracted pure message model, normalizers, streaming reducers, grouping, timeline absorption, and storage helpers.
import { type Dispatch,type MouseEvent as ReactMouseEvent,type SetStateAction } from "react";
import { validPluginAppCallId } from "../../lib/turnTimeline";
import { type CodexDesktopWriterState } from "../../lib/codexDesktopWriter";
import { type ChatToastNotice } from "../../components/ChatToast";
import type { RuntimeContextUsage,RuntimeContextCapabilities,ProductContextState,ChatResponseMetadata as ResponseMetadata } from "../../types";
import type { BackgroundTask, BackgroundTaskReportMeta } from "../../types";
import type { CompanionPanel } from "../../lib/desktop-companion";
import { attachBackgroundCards } from "../../lib/chatBackgroundCards";
import { readableAnnotationText,type ExcerptSource } from "../../lib/chatExcerpts";
import { parseChatAnnotations,readableAnnotationReply,type AnnotatedMessage,type ChatAnnotation } from "../../lib/chatAnnotations";
import { inspirationCitations, separateChatHtmlCards, type InspirationCitation, type HtmlArtifactPolicy } from "../../lib/markdown";
import { withoutPlanSteps,type ChatPlanEntry as PlanEntry } from "../../lib/chatPlan";
import { normalizeNativePagePart,nativePageSummary,legacyUiFallbackText,groupNativeUiHistory,type NativePageArtifactPart } from "../../lib/chatUiContent";
import { chatSelectionAt,writeChatClipboard,type ChatClipboardAttachment } from "../../lib/chatClipboard";
import { CHAT_HISTORY_PAGE_SIZE } from "../../lib/chatHistoryPager";
import { isBareErrorCode,translateGatewayError } from "../../lib/gatewayErrors";
import {
type ComposerModelSelection,
nativeChatMedia,keyedChatChildren,
keyedChatGroups,
keyedChatMessages,type ChatAttachment,
type ChatMediaFact,normalizeOpenClawMediaFacts
} from "../../lib/chatRuntime";
import {
normalizeChatCanvasWidgetPart,
normalizeChatCanvasWidgetParts,
} from "../../lib/chatWidget";
import { createPendingChatSendStore,createPendingNativeChatStopStore } from "../../lib/chatSendRecovery";
import { openClawPreambleIds,openClawPreambleKey } from "../../lib/openclawPreambles";
import {
interruptedApprovalEntry,type ChatPromptEntry,
type ChatPromptResponse
} from "../ChatPromptCard";
import {
stepsFromParts,mergeNativeTurnSteps as mergeObservedTurnSteps,turnElapsedMs,
type TurnTiming,type TimelinePartLike,type TurnStep,type TurnTimelineState
} from "../../lib/turnTimeline";
import { sessionKindOf } from "../../lib/sessionKind";
import { sessionDisplayTitle } from "../../lib/sessionDisplay";
import { isInterSessionUserMessage,isScheduledCronUserMessage } from "../../lib/chatMessageVisibility";
import {
backendOfSessionRows,
mergeLiveText
} from "../../lib/chatBackend";
import { watchMessage } from "../../lib/watchMessage";
import { trackingAnchor } from "../ChatFollowUpContext";
import type { WatchMessageDetails } from "../../types";
import type {
ChatCanvasWidgetPreview,
ChatCapabilities,GlobalChatSearchHit,GlobalGroupChatSearchHit,OpenClawProgressCard,
OpenClawQuestion,
OpenClawQuestionPromptEntry,UnifiedModel
} from "../../types";
type ChatConnectorSelection = string; // Read-only historical account selection.



// 暂时隐藏普通/沉浸聊天共用菜单的分叉入口，保留底层能力。
export const SHOW_SESSION_FORK = false;
// The optional header control generates a product summary. The composer meter uses /compact.
export const SHOW_CHAT_CONTEXT_USAGE = false;
// 报错区的「压缩上下文」发送 /compact：Service 原生压缩线程，压不了就换线程。
// 顶部入口（受 SHOW_CHAT_CONTEXT_USAGE 隐藏）是「生成产品摘要」，两者分工不同。
export const COMPACT_CONTEXT_ERROR = /^(?:CONTEXT_COMPACTION_REQUIRED|CONTEXT_HANDOFF_FAILED|RUNTIME_COMPACTION_(?:FAILED|TIMEOUT|ACCEPTANCE_UNKNOWN)|PRODUCT_COMPACTION_[A-Z_]+)$/u;
export const offersCompactContext = (m: { errorCode?: string; automation?: string }) =>
  m.automation !== "cron" && !!m.errorCode && COMPACT_CONTEXT_ERROR.test(m.errorCode);

// Native React chat over the loopback /__chatws broker. The broker auto-performs
// the device-auth handshake against the federating proxy, so here we just speak
// the plain gateway protocol: sessions.list / chat.history / chat.send + `chat`
// stream events. No browser-side crypto/pairing.
//
// The rendering reproduces the legacy "liquid glass" chat skin (ChatPage.css),
// driven entirely by the real gateway frame shapes (verified live): sessions
// carry model/provider/thinking/totalTokens/contextTokens/updatedAt; messages
// carry role (user|assistant|toolResult), a string-or-parts `content`
// (text|thinking|toolCall), timestamp, model, usage, stopReason, errorMessage.

// Live activity status shown as a dot+label in the chat header / agent list.
// 首次连接与已连接后的中断分开呈现；后端曾就绪的证据只保留在本次页面生命周期。
// Hermes 的精确就绪状态仍只用于 composer 门禁，不占用 Agent 行的缓存预览。
export type LiveStatus = "running" | "online" | "offline" | "connecting" | "reconnecting";

export interface SessionRow {
  agentOffline?: boolean;
  spawnedBy?: string;
  parentSessionKey?: string;
  lastRunId?: string;
  lastRunError?: string;
  inspirationId?: string;
  kind?: string;
  source?: string;
  mainSession?: boolean;
  codexDesktopSourceError?: string;
  codexDesktopWriter?: CodexDesktopWriterState;
  key: string;
  sessionId?: string; // host-owned physical id; never derive from the routing key
  backendId?: string;
  displayName?: string;
  label?: string;
  derivedTitle?: string;
  lastMessagePreview?: string;
  subject?: string;
  title?: string;
  name?: string;
  agentId?: string;
  agentName?: string;
  updatedAt?: number;
  runtime?: string;
  model?: string;
  modelProvider?: string;
  thinkingDefault?: string;
  thinkingLevel?: string;
  thinkingOptions?: string[];
  fastMode?: boolean;
  totalTokens?: number;
  totalTokensFresh?: boolean;
  contextTokens?: number;
  contextUsage?: RuntimeContextUsage | null;
  contextCapabilities?: RuntimeContextCapabilities;
  productContext?: ProductContextState;
  status?: string;
  hasActiveRun?: boolean;
  permissionMode?: string;
}
/** A history snapshot can contain commentary while the reply is still running. */
export function isSessionReplyPending(session?: Pick<SessionRow, "hasActiveRun" | "status">): boolean {
  return session?.hasActiveRun ?? ["queued", "starting", "running", "waiting_approval", "waiting_input",
    "reconnecting", "needs_verification"].includes(session?.status ?? "");
}
export interface SessionListSnapshot {
  rows: SessionRow[];
  degradedBackends: Set<string>;
}
export const GLOBAL_SEARCH_PAGE_SIZE = 50;
export interface PendingSearchJump extends GlobalChatSearchHit {
  query: string;
  token: number;
}

export function globalSearchHitIdentity(hit: GlobalChatSearchHit | GlobalGroupChatSearchHit): string {
  if ("kind" in hit) return JSON.stringify([hit.kind, hit.ownerScope, hit.message.groupId, hit.message.id]);
  return [
    hit.backendId,
    hit.agentId,
    hit.key,
    hit.sessionId || "",
    hit.messageId || "",
    hit.role || "",
    hit.ts ?? "",
    hit.snippet,
  ].join("\u0000");
}

export type PartType = "text" | "thinking" | "toolCall" | "toolResult" | "plan" | "prompt" | "timeline" | "canvas" | "page_artifact" | "html_attachment";

export interface GatewayContractSnapshot {
  protocol: number;
  server: { version: string; buildId?: string };
  features: { methods: string[]; events: string[]; capabilities: string[] };
  auth: { role: string; scopes: string[] };
  policy: {
    maxPayload: number;
    maxBufferedBytes: number;
    attachments?: { maxBytes: number; maxImageBytes: number };
    allowedSessionVisibilities?: string[];
  };
}

export function gatewayAdvertises(
  snapshot: GatewayContractSnapshot | null,
  kind: "methods" | "events",
  value: string,
): boolean {
  return snapshot?.features[kind].includes(value) === true;
}

export function gatewayHasScope(snapshot: GatewayContractSnapshot | null, scope: string): boolean {
  return snapshot?.auth.scopes.includes(scope) === true;
}

export function gatewaySupportsQuestions(snapshot: GatewayContractSnapshot | null): boolean {
  return gatewayHasScope(snapshot, "operator.questions")
    && gatewayAdvertises(snapshot, "methods", "question.list")
    && gatewayAdvertises(snapshot, "methods", "question.resolve")
    && gatewayAdvertises(snapshot, "events", "question.requested")
    && gatewayAdvertises(snapshot, "events", "question.resolved");
}

export function gatewaySupportsProgressCards(snapshot: GatewayContractSnapshot | null): boolean {
  return gatewayHasScope(snapshot, "operator.read")
    && gatewayAdvertises(snapshot, "methods", "progressCard.get")
    && gatewayAdvertises(snapshot, "events", "progressCard.changed");
}

export function normalizeGatewayContract(raw: unknown): GatewayContractSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, any>;
  if (
    !Number.isInteger(value.protocol)
    || typeof value.server?.version !== "string"
    || !Array.isArray(value.features?.methods)
    || !Array.isArray(value.features?.events)
    || !Array.isArray(value.features?.capabilities)
    || typeof value.auth?.role !== "string"
    || !Array.isArray(value.auth?.scopes)
    || !Number.isInteger(value.policy?.maxPayload)
    || !Number.isInteger(value.policy?.maxBufferedBytes)
  ) return null;
  const strings = (items: unknown[]) => items.filter((item): item is string => typeof item === "string");
  return {
    protocol: value.protocol,
    server: {
      version: value.server.version,
      ...(typeof value.server.buildId === "string" ? { buildId: value.server.buildId } : {}),
    },
    features: {
      methods: strings(value.features.methods),
      events: strings(value.features.events),
      capabilities: strings(value.features.capabilities),
    },
    auth: { role: value.auth.role, scopes: strings(value.auth.scopes) },
    policy: {
      maxPayload: value.policy.maxPayload,
      maxBufferedBytes: value.policy.maxBufferedBytes,
      ...(Number.isInteger(value.policy.attachments?.maxBytes)
        && Number.isInteger(value.policy.attachments?.maxImageBytes)
        ? { attachments: {
          maxBytes: value.policy.attachments.maxBytes,
          maxImageBytes: value.policy.attachments.maxImageBytes,
        } }
        : {}),
      ...(Array.isArray(value.policy.allowedSessionVisibilities)
        ? { allowedSessionVisibilities: strings(value.policy.allowedSessionVisibilities) }
        : {}),
    },
  };
}

export function normalizeOpenClawQuestion(raw: unknown): OpenClawQuestion | null {
  if (!raw || typeof raw !== "object") return null;
  const question = raw as Record<string, unknown>;
  if (
    typeof question.questionId !== "string" || !question.questionId
    || typeof question.header !== "string"
    || typeof question.question !== "string"
    || !Array.isArray(question.options)
  ) return null;
  const options = question.options.map((rawOption) => {
    if (!rawOption || typeof rawOption !== "object") return null;
    const option = rawOption as Record<string, unknown>;
    if (typeof option.label !== "string" || !option.label) return null;
    return {
      label: option.label,
      ...(typeof option.description === "string" ? { description: option.description } : {}),
    };
  });
  if (options.some((option) => option === null)) return null;
  const secretStore = question.secretStore && typeof question.secretStore === "object"
    ? question.secretStore as Record<string, unknown>
    : null;
  if (secretStore && (
    typeof secretStore.name !== "string" || !secretStore.name
    || (secretStore.kind !== "secret" && secretStore.kind !== "env")
  )) return null;
  const secretStoreExisting = question.secretStoreExisting && typeof question.secretStoreExisting === "object"
    ? question.secretStoreExisting as Record<string, unknown>
    : null;
  if (secretStoreExisting && !Number.isInteger(secretStoreExisting.updatedAtMs)) return null;
  return {
    questionId: question.questionId,
    header: question.header,
    question: question.question,
    options: options as OpenClawQuestion["options"],
    ...(typeof question.multiSelect === "boolean" ? { multiSelect: question.multiSelect } : {}),
    ...(typeof question.isOther === "boolean" ? { isOther: question.isOther } : {}),
    ...(typeof question.isSecret === "boolean" ? { isSecret: question.isSecret } : {}),
    ...(secretStore ? {
      secretStore: {
        name: secretStore.name as string,
        kind: secretStore.kind as "secret" | "env",
        ...(Array.isArray(secretStore.allowedHosts)
          ? { allowedHosts: secretStore.allowedHosts.filter((host): host is string => typeof host === "string") }
          : {}),
        ...(typeof secretStore.reason === "string" ? { reason: secretStore.reason } : {}),
      },
    } : {}),
    ...(secretStoreExisting ? {
      secretStoreExisting: {
        updatedAtMs: secretStoreExisting.updatedAtMs as number,
        ...(typeof secretStoreExisting.updatedBy === "string"
          ? { updatedBy: secretStoreExisting.updatedBy }
          : {}),
      },
    } : {}),
  };
}

export function normalizeOpenClawQuestionPrompt(raw: unknown, now = Date.now()): OpenClawQuestionPromptEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.id !== "string" || !record.id
    || typeof record.sessionKey !== "string" || !record.sessionKey
    || record.status !== "pending"
    || !Number.isInteger(record.createdAtMs)
    || !Number.isInteger(record.expiresAtMs)
    || (record.expiresAtMs as number) <= now
    || !Array.isArray(record.questions)
  ) return null;
  const questions = record.questions.map(normalizeOpenClawQuestion);
  if (!questions.length || questions.some((question) => question === null)) return null;
  return {
    id: record.id,
    kind: "openclaw_question",
    questions: questions as OpenClawQuestion[],
    sessionKey: record.sessionKey,
    ...(typeof record.agentId === "string" ? { agentId: record.agentId } : {}),
    ...(typeof record.runId === "string" ? { runId: record.runId } : {}),
    createdAtMs: record.createdAtMs as number,
    expiresAtMs: record.expiresAtMs as number,
    status: "pending",
  };
}

export function isOpenClawQuestionPrompt(entry: ChatPromptEntry): entry is OpenClawQuestionPromptEntry {
  return entry.kind === "openclaw_question" && "questions" in entry && "expiresAtMs" in entry;
}

export function openClawQuestionResolveParams(
  id: string,
  response: ChatPromptResponse,
): { id: string; cancel: true } | { id: string; answers: { answers: Record<string, string[]> } } {
  if (response.action === "cancel") return { id, cancel: true };
  if (!response.questionAnswers) throw new Error("question answers required");
  // OpenClaw 2026.8.1 intentionally wraps the answer map in QuestionAnswers.
  return { id, answers: { answers: response.questionAnswers } };
}

export function progressCardPlan(card: OpenClawProgressCard): PlanEntry[] {
  // A durable card may remain available after its turn has finished. Once every
  // concrete step is complete it is historical, not live state for the next turn.
  if (card.steps?.length && card.steps.every((step) => step.status === "completed")) return [];
  const entries: PlanEntry[] = (card.steps ?? []).map((step) => ({
    content: step.step,
    status: step.status,
  }));
  if (!entries.length) entries.push({ content: "", status: "pending" });
  entries[0] = {
    ...entries[0],
    progressRevision: card.revision,
    progressUpdatedAt: card.updatedAt,
    ...(card.markdown ? { progressMarkdown: card.markdown } : {}),
  };
  return entries;
}

export function normalizeOpenClawProgressCard(raw: unknown, expectedSessionKey: string): OpenClawProgressCard | null {
  if (!raw || typeof raw !== "object") return null;
  const card = raw as Record<string, unknown>;
  if (
    card.sessionKey !== expectedSessionKey
    || !Number.isInteger(card.revision) || (card.revision as number) < 1
    || !Number.isInteger(card.updatedAt)
    || (card.markdown !== undefined && typeof card.markdown !== "string")
    || (card.steps !== undefined && !Array.isArray(card.steps))
  ) return null;
  const steps = Array.isArray(card.steps) ? card.steps.map((rawStep) => {
    if (!rawStep || typeof rawStep !== "object") return null;
    const step = rawStep as Record<string, unknown>;
    if (
      typeof step.step !== "string"
      || (step.status !== "pending" && step.status !== "in_progress" && step.status !== "completed")
    ) return null;
    return { step: step.step, status: step.status };
  }) : undefined;
  if (steps?.some((step) => step === null)) return null;
  return {
    sessionKey: expectedSessionKey,
    revision: card.revision as number,
    updatedAt: card.updatedAt as number,
    ...(typeof card.markdown === "string" ? { markdown: card.markdown } : {}),
    ...(steps ? { steps: steps as OpenClawProgressCard["steps"] } : {}),
  };
}
export interface Part {
  type: PartType;
  inspirationCitations?: InspirationCitation[];
  activity?: boolean; // explicit public progress, distinct from answer text
  pageArtifact?: NativePageArtifactPart;
  htmlAttachment?: { artifactId: string; label: string };
  segmentId?: string;
  sourceEventId?: string;
  preview?: ChatCanvasWidgetPreview;
  rawText?: string;
  text?: string;
  planEntries?: PlanEntry[]; // plan part: the agent's todo list (ACP plan event)
  diff?: { path: string; oldText: string; newText: string }; // file-edit diff (write/patch)
  diffText?: string; // unified diff text (Hermes gateway inline_diff)
  durationS?: number; // tool runtime seconds (Hermes gateway tool.complete)
  promptEntry?: ChatPromptEntry; // prompt part: blocking agent request card
  toolName?: string;
  toolCallId?: string;
  toolArgs?: unknown; // toolCall arguments → rendered into the card title (url/query/…)
  pluginAppCallId?: string;
  isError?: boolean; // toolResult: the tool failed (→ "Tool error …" red card)
  steps?: TurnStep[]; // timeline part(R339): 回合过程步骤(吸收自 thinking/toolCall/toolResult/plan)
  liveTimeline?: boolean;
  turnTiming?: TurnTiming;
  recoveredSteps?: TurnStep[];
}
export interface Usage {
  totalTokens?: number;
  input?: number; // gateway field names (verified live); *Tokens kept as fallback aliases
  output?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheRead?: number;
  cacheWrite?: number;
  contextUsed?: number; // Hermes gateway: current context-window occupancy
  contextMax?: number; //  … window size
  contextPercent?: number; //  … occupancy percent (server-computed)
  cost?: { total?: number };
}
export interface ChatFile extends Omit<Partial<ChatMediaFact>, "kind"> {
  name: string;
  kind: string;
  src?: string;
  path?: string;
  nativeRef?: ChatAttachment["nativeRef"];
}
export type ContinuationReference = { kind: "user_message" | "assistant_message"; eventId: string }
  | { kind: "attachment"; eventId: string; attachmentId: string };
export interface ChatMsg {
  role: "user" | "assistant" | "toolResult" | "system";
  parts: Part[];
  agentGreeting?: boolean;
  nativeDisplayId?: string;
  nativeRunId?: string;
  turnStartId?: string; // display action identity of this reply's saved process
  activityRunId?: string; // canonical history owner, independent of native display identity
  openclawPreambleIds?: string[];
  openclawPreambleKey?: string; // public stream item identity, not a canonical message id
  openclawLivePreamble?: boolean;
  explicitTurnBoundaries?: boolean;
  automation?: "cron" | "continuation";
  proactiveNoticeId?: string;
  watchDetails?: WatchMessageDetails;
  // A report a background task posted into this chat; published like a notice.
  backgroundReport?: BackgroundTaskReportMeta;
  backgroundCards?: BackgroundTask[];
  sourceEventIds?: string[];
  canonicalSourceEventId?: string;
  continuationSource?: { eventId: string; hasAttachments: boolean };
  groupContinuation?: { groupId: string; ownerScope: string; sourceEventId: string };
  id?: string; // canonical gateway identity — kept separate from local UI actions
  actionId?: string; // per-session hide/pin identity, including messages without a gateway id
  ts?: number;
  model?: string;
  provider?: string;
  usage?: Usage;
  responseMetadata?: ResponseMetadata;
  stopReason?: string;
  errorMessage?: string;
  errorCode?: string;
  recoveryDraftRestored?: boolean;
  canCompactAndContinue?: boolean;
  contextRecoverySourceRunId?: string;
  requiredInputTokens?: number;
  summaryOnly?: boolean;
  toolName?: string;
  isError?: boolean;
  images?: string[];
  // 非图片附件（PDF / 任意文件 / 视频）随用户气泡显示。带 `src` 的视频渲染成可
  // 播放的预览窗（点击进 lightbox 播放），其余渲染成文件 chip。图片仍走 `images`。
  files?: ChatFile[];
  nativeAttachments?: ChatAttachment[];
  retryAttachments?: ChatAttachment[];
  connectorSelection?: ChatConnectorSelection[];
  connectorSelectionSnapshot?: Array<{ connectionId: string; service: string; label: string; generation: number }>;
  legacyPluginSelection?: Array<{ installationId: string; revision: number }>;
  legacyPluginSelectionSnapshot?: Array<{ installationId: string; revision: number; packageName: string; declaredVersion: string | null }>;
  localSendId?: string;
  localSlashId?: string;
  idempotencyKey?: string;
  inspirationSendOperationId?: string;
  pending?: boolean;
  finalReplyStreaming?: boolean;
  promptResponse?: boolean;
  promptRequestId?: string;
  promptQuestion?: string;
  promptQuote?: { id: string; text: string };
  interimReply?: true;
  interimActivityId?: number;
  turnTiming?: TurnTiming;
  settledPending?: boolean; // stopped live tail awaiting its terminal frame or canonical history
  keepLiveLayout?: boolean; // this turn's rendered text keeps its layout through history replacement
  ephemeral?: "progressCard";
  local?: boolean; // client-generated (slash-command result) — rendered as a neutral info bubble
  provenance?: { kind?: string; sourceTool?: string } | null; // gateway message provenance (e.g. kind:"inter_session" = routed from another session/tool, not typed by the user)
  repeat?: number; // >1 ⇒ this bubble stands in for N consecutive identical failed turns (see collapseErrorRuns)
  errPrefix?: string; // system error bubble: i18n key wrapping the raw gateway error (parts hold the RAW string; translation happens at render so it follows language switches)
  divider?: { sealedAt: number | null; fromReset: boolean; truncated?: boolean }; // archive segment boundary — not a real message; renders as a reset divider line
  // Backend timeline row (not a turn): renders as a quiet one-line divider like
  // `divider`, NOT as the red system/error bubble. For model switches, `model`
  // carries the new model; `parts` keep the backend's raw text for the hover title.
  notice?: "modelSwitch" | "runInterrupted" | "followUpCreated" | "scheduleSaved" | "tasksSaved" | "contextCompacted" | "contextRenewed" | "processComplete";
}

export function savedTaskLabel(notice: ChatMsg["notice"]) {
  if (notice === "followUpCreated") return "chatErrors:runtime.FOLLOW_UP_CREATED_REPLY_INTERRUPTED";
  if (notice === "scheduleSaved") return "chatErrors:runtime.SCHEDULE_SAVED_REPLY_INTERRUPTED";
  if (notice === "tasksSaved") return "chatErrors:runtime.TASKS_SAVED_REPLY_INTERRUPTED";
}

export function taskTerminalDisplay(code?: string): Pick<ChatMsg, "notice" | "errPrefix"> {
  if (code === "FOLLOW_UP_CREATED_REPLY_INTERRUPTED") return { notice: "followUpCreated" };
  if (code === "SCHEDULE_SAVED_REPLY_INTERRUPTED") return { notice: "scheduleSaved" };
  if (code === "TASKS_SAVED_REPLY_INTERRUPTED") return { notice: "tasksSaved" };
  return { errPrefix: "chat.errorPrefix" };
}

export type ChatTurnActivity = { steps: TurnStep[]; live?: boolean; runId?: string; timing?: TurnTiming; recoveredSteps?: TurnStep[] };


export function activityOwnerOf(message: ChatMsg) {
  if (message.turnStartId) return `turn:${message.turnStartId}`;
  const runId = message.nativeRunId ?? message.activityRunId;
  return runId ? `run:${runId}` : message;
}

// Chat renders every public progress message in its own text bubble.
export function visibleTimelineSteps(steps: TurnStep[]) {
  return withoutPlanSteps(steps).filter(step =>
    step.kind !== "user" && step.kind !== "final" && step.kind !== "text"
    && (step.kind !== "thinking" || !!step.text?.trim()));
}

// ---- pure helpers -------------------------------------------------------

// "agent:maya:main" → "maya"; the avatar id + display name derive from this.
export function agentOf(key: string): string {
  const segs = String(key || "").split(":");
  return segs[1] || segs[0] || key;
}
export function sessionAgentScope(row: SessionRow): string {
  return JSON.stringify([backendOfSessionRows([row], row.key, agentOf(row.key)), agentOf(row.key)]);
}
export function inheritedModelChoice(
  models: UnifiedModel[],
  modelId: string | null | undefined,
  backendId: string,
  provider?: string,
): UnifiedModel | undefined {
  if (!modelId) return undefined;
  const candidates = models.filter((m) => m.id === modelId && m.backendId === backendId);
  if (provider) return candidates.find((m) => m.provider === provider);
  return candidates.length === 1 ? candidates[0] : undefined;
}
// 双发去重窗口：同一会话内相同正文在此窗口内再次发送 → 判为一次逻辑发送被双触发
// （重连清 inFlight / 一次 Enter 走了两条 submit 路径），复用同一 idempotencyKey 让网关折叠。
// 取 15s 覆盖已观测到的 ~13s 重连间隔；代价仅是 15s 内故意重发的同一句会被并成一条。
export const DUP_SEND_WINDOW_MS = 15_000;
export const pendingChatSendStore = createPendingChatSendStore(() => localStorage);
export const pendingNativeChatStopStore = createPendingNativeChatStopStore(() => localStorage);
export const STOP_NOTICE_DELAY_MS = 5_000;
export const readPendingTrackedSends = pendingChatSendStore.read;
export const rememberPendingTrackedSend = pendingChatSendStore.remember;
export const hasPendingTrackedSend = pendingChatSendStore.has;
export const forgetPendingTrackedSend = pendingChatSendStore.forget;
// Preflight uses a fixed-width UUID sample; the real idempotency key generated
// immediately before chat.send has the same ASCII byte length.
export const CHAT_SEND_IDEMPOTENCY_SAMPLE = "00000000-0000-4000-8000-000000000000";
// 回合终结 → 补发待发队列队首的延迟：躲开 final 分支 loadHistory(refresh) 的重拉窗口，
// 减少刚补发的 user 气泡被旧历史覆盖的闪烁（session.message 的 300ms 合并重拉会兜底恢复）。
export const QUEUE_FLUSH_DELAY_MS = 400;
// 待发队列条目（R357）：生成中回车的消息排队，回合终结后按 FIFO 链式补发。
export type SlashSend = boolean | "button";
export type QueuedMsg = { id: string; text: string; atts: ChatAttachment[];
  expectedModel?: ComposerModelSelection;
  recovery?: { backendId: string; isSlash: SlashSend; displayText: string } };
// First text part of a normalized message (user/system/assistant-text live there).
export function msgText(m: ChatMsg): string {
  return m.parts.find((p) => typeof p.text === "string")?.text?.trim() ?? "";
}

// ---- 附件在历史里的还原 ----
//
// OpenClaw 2026.8.1 在 `__openclaw.media` 提供安全的结构化媒体事实；Hermes 仍通过
// 转录 marker（`[image ×N]` / `[pdf: x]` / `[file: x]`）与 Attached Context 表达。
// IndexedDB 只作为发送后尚未拿到权威历史、旧转录或可播放视频 bytes 的本机回退。
export const ATTACH_MARKER_RE = /\[(?:image ×(\d+)|(pdf|file): ([^\]]+))\]/g;
// Hermes 服务端把 `@file:` 引用**展开**进用户消息的权威转录：原文之后跟一段
//   --- Attached Context ---
//   📄 @file:.hermes/desktop-attachments/x.md (4 tokens)
//   <文件全文>
// final 之后我们重取权威历史，本地那份 `[file: x]` marker 就被它取代了。
// 这一大段对用户是纯噪音（他自己发的文件），剥掉、只留 chip。
export const ATTACHED_CONTEXT_RE = /\n*---\s*Attached Context\s*---\n([\s\S]*)$/;
export const FILE_REF_RE = /@file:([^\s()]+)/g;
// OpenClaw 网关给「只有媒体、没有文字」的用户消息写的固定占位串。它不是用户输入，
// 显示出来毫无意义（截图实证），且会让缓存 key 对不上（发送时文本是空）。
export const OPENCLAW_MEDIA_PLACEHOLDER = "[User sent media without caption]";
// 文件 dataURL 的缓存上限（base64 字符数，~12MB 原始字节）。超过就只缓存文件名，
// 重载后回落成 chip —— 预览很好，但不值得为它塞爆浏览器存储配额。
export const FILE_CACHE_MAX_BYTES = 16 * 1024 * 1024;
export const MEDIA_METADATA_TIMEOUT_MS = 2_000;

export function readBrowserMediaMetadata(file: File, kind: ChatAttachment["kind"]): Promise<Pick<ChatAttachment, "durationMs" | "width" | "height">> {
  if ((kind !== "audio" && kind !== "video") || !URL?.createObjectURL) return Promise.resolve({});
  return new Promise((resolve) => {
    const source = URL.createObjectURL(file);
    const media = document.createElement(kind === "video" ? "video" : "audio");
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      URL.revokeObjectURL(source);
      const durationMs = Number.isFinite(media.duration) && media.duration >= 0 ? Math.round(media.duration * 1000) : undefined;
      const video = kind === "video" ? media as HTMLVideoElement : null;
      resolve({
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(video && video.videoWidth > 0 ? { width: video.videoWidth } : {}),
        ...(video && video.videoHeight > 0 ? { height: video.videoHeight } : {}),
      });
    };
    const timer = setTimeout(finish, MEDIA_METADATA_TIMEOUT_MS);
    media.onloadedmetadata = finish;
    media.onerror = finish;
    media.preload = "metadata";
    media.src = source;
  });
}

export function attachmentChipTitle(file: ChatFile): string {
  const meta: string[] = [];
  if (typeof file.sizeBytes === "number") meta.push(`${Math.round(file.sizeBytes / 1024)} KB`);
  if (typeof file.durationMs === "number") meta.push(`${(file.durationMs / 1000).toFixed(1)}s`);
  if (file.width && file.height) meta.push(`${file.width}×${file.height}`);
  return meta.length ? `${file.name} · ${meta.join(" · ")}` : file.name;
}

/** 历史里只剩文件名时，按扩展名判类别（决定 chip 图标；视频能否播放另看有无 src）。 */
export function kindFromFilename(name: string): string {
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(name)) return "video";
  return "file";
}

/**
 * 从历史文本里剥出附件信息，返回 {纯文本, files}。两种来源都认：服务端展开的
 * 「Attached Context」区块（权威，Hermes），和我们本地转录写的 `[file: x]`
 * marker（转录尚未被权威历史取代时）。都没有就原样返回。
 */
export function extractAttachmentMarkers(text: string): { text: string; files: ChatFile[]; imageCount: number } {
  const files: ChatFile[] = [];
  let body = text;
  const ctx = ATTACHED_CONTEXT_RE.exec(body);
  if (ctx) {
    body = body.slice(0, ctx.index);
    for (const m of ctx[1].matchAll(FILE_REF_RE)) {
      const ref = String(m[1]);
      const name = ref.split("/").pop()?.trim();
      if (!name) continue;
      const kind = kindFromFilename(name);
      // 视频直接从服务端取（附件就存在那儿），预览因此不依赖浏览器本地缓存——
      // 后者按 origin 隔离，换端口/换设备/清缓存就没了。`rel` 是相对家目录的
      // 引用路径，服务端补全并做包含性校验。
      const src = kind === "video" && !ref.startsWith("/") ? `/__media?rel=${encodeURIComponent(ref)}` : undefined;
      const path = ref.startsWith("/") || ref.startsWith("~/") ? ref
        : ref.startsWith(".hermes/desktop-attachments/") ? `~/${ref}` : undefined;
      files.push({ name, kind, ...(src ? { src } : {}), ...(path ? { path } : {}) });
    }
  }
  let imageCount = 0;
  body = body.replace(ATTACH_MARKER_RE, (_m, imgN, kind, name) => {
    if (imgN) imageCount += Number(imgN) || 0;
    else if (name) {
      const n = String(name).trim();
      if (!files.some((f) => f.name === n)) files.push({ name: n, kind: String(kind) });
    }
    return "";
  });
  // `[image ×N]` is an attachment fact, even when history omits the bytes.
  return { text: body.replace(/[ \t]+$/gm, "").trim(), files, imageCount };
}
// Envelope/heartbeat records: the agent's "alive, nothing to report" ack (HEARTBEAT_OK /
// NO_REPLY) plus its paired "[OpenClaw …]" poll/envelope prompt. The gateway returns these
// RAW in chat.history — upstream's own Control UI omits them at *render* time, not the
// server (docs/web/control-ui.md: "omits assistant entries whose whole visible text is only
// … HEARTBEAT_OK"). We mirror that: applied at the display chokepoint (the `groups` memo) so
// every source — initial load, grafted older region, stream finalize, refresh — is covered.
// Upstream's heartbeat-ack cutoff (control-ui `_p` default maxAckChars): after the token is
// stripped, a remainder this short or shorter still counts as "nothing meaningful to report",
// so the whole turn is omitted — e.g. "HEARTBEAT_OK — OPEN 3 / IN-PROGRESS 2…". >300 ⇒ survives.
export const HEARTBEAT_ACK_MAX_CHARS = 300;
// Strip the HEARTBEAT_OK / NO_REPLY ack token from a line's edges — a lean port of the gateway's
// stripHeartbeatToken (upstream src/auto-reply/heartbeat.ts). A bare "HEARTBEAT_OK" → "";
// "HEARTBEAT_OK\n\nOPEN 3 positions" → "OPEN 3 positions"; a token-free line passes through. The
// caller (isHeartbeatNoise / the list preview) decides whether what's left is short enough to be
// just an ack.
export function stripHeartbeatToken(raw: string): string {
  if (!/\b(?:HEARTBEAT_OK|NO_REPLY)\b/.test(raw)) return raw.trim();
  let t = raw.replace(/<[^>]*>/g, " ").trim();
  for (const tok of ["HEARTBEAT_OK", "NO_REPLY"]) {
    const bare = t.replace(/^[*`~_\s]+|[*`~_\s]+$/g, "");
    if (bare === tok) return "";
    if (bare.startsWith(tok)) t = bare.slice(tok.length).replace(/^[\s\-–—:：.。,，、*`~_]+/, "").trim();
    else if (bare.endsWith(tok)) t = bare.slice(0, bare.length - tok.length).replace(/[\s\-–—:：.。,，、*`~_]+$/, "").trim();
  }
  return t.trim();
}
// Heartbeat/envelope noise the gateway returns raw in chat.history but upstream's Control UI
// omits at *render* time (docs/web/control-ui.md): a "[OpenClaw …]" poll/envelope prompt, or an
// assistant turn whose whole visible answer is just the HEARTBEAT_OK / NO_REPLY ack.
export function isHeartbeatNoise(m: ChatMsg): boolean {
  if (m.role === "user") {
    const t = msgText(m);
    return t === "[OpenClaw heartbeat poll]" || t.startsWith("[OpenClaw ");
  }
  if (m.role === "assistant") {
    // Mirror upstream's control-ui render omit (bundle `bp`→`_p`): test the VISIBLE text only
    // (text parts concatenated; thinking/reasoning ignored, exactly like upstream `yp`), and never
    // drop a turn that did real work — a tool call/result is visible non-text content, so it's a
    // genuine turn. An ack = the token was stripped AND what's left is nothing meaningful: empty
    // OR a short ≤300-char trailer ("HEARTBEAT_OK — OPEN 3 / IN-PROGRESS 2…"). A long (>300) report
    // survives — it said something substantive.
    if (m.parts.some((p) => p.type === "toolCall" || p.type === "toolResult")) return false;
    const visible = m.parts
      .filter((p) => p.type === "text")
      .map((p) => p.text ?? "")
      .join("")
      .trim();
    if (!visible) return false;
    const rest = stripHeartbeatToken(visible);
    return rest !== visible && rest.length <= HEARTBEAT_ACK_MAX_CHARS;
  }
  return false;
}
// Raw-text twin of isHeartbeatNoise's assistant branch — used at the live `chat` final event
// (we have raw reply text there, not a ChatMsg). Empty/silent or a bare/short heartbeat ack ⇒ noise
// (don't flag unread); real text ⇒ a genuine new message worth a dot.
export function isHeartbeatAckText(text: string): boolean {
  const v = (text || "").trim();
  if (!v || v === "[SILENT]") return true;
  const rest = stripHeartbeatToken(v);
  return rest !== v && rest.length <= HEARTBEAT_ACK_MAX_CHARS;
}
// System-injected user-role prompts (cron heartbeats, automation envelopes):
// "[System: 自动TODO巡检] …", "[Tue 2026-05-19 00:00 GMT+8] [System: 自动任务触发] …",
// and the gateway's custom heartbeat prompt body ("Read HEARTBEAT.md …"). They ARE
// user-role messages in the transcript, but rendering them as the user's own yellow
// bubbles floods the thread ("黄墙") — so the thread collapses them to a compact
// expandable row, and list previews / real-activity times skip them like heartbeats.
// Conservative on purpose: only clearly machine-marked openings match.
export function isInjectedPrompt(m: ChatMsg): boolean {
  if (m.role !== "user" || m.local) return false;
  const t0 = msgText(m);
  if (!t0) return false;
  // 后台完成通知没有跨会话 provenance 时仍按机器注入折叠。
  if (t0.startsWith("A background task completed.")) return true;
  // cron / system / 心跳自动 prompt（[System: …] / [OpenClaw …] / Read HEARTBEAT.md）
  if (/^\s*(?:\[[^\]\n]{0,80}\]\s*)?\[(?:System|OpenClaw)\b[^\]]*\]/i.test(t0)) return true;
  // 网关把 cron 产出/系统事件镜像成一条 user-role 消息时，每行加「裸」System:/OpenClaw:
  // 前缀（无方括号，如 "System: [2026-07-01 …] 好的，数据采集完成…"）→ 也折叠，别铺成黄墙。
  if (/^\s*(?:\[[^\]\n]{0,80}\]\s*)?(?:System|OpenClaw):\s/i.test(t0)) return true;
  if (t0.startsWith("Read HEARTBEAT.md")) return true;
  // 机器注入到 transcript 的 user-role 文本——都不是用户在输入框打的，一律折叠：
  // Claude Code Skill 工具加载头（"Base directory for this skill: …" + skill 正文）、
  // SessionStart hook / <system-reminder> / superpowers 注入。保守：只匹配明确的机器开头。
  if (t0.startsWith("Base directory for this skill:")) return true;
  if (/^\s*<(?:system-reminder|EXTREMELY[_-]IMPORTANT|SUBAGENT-STOP)\b/i.test(t0)) return true;
  if (t0.startsWith("You have superpowers")) return true;
  return false;
}
// claude-cli/Claude Code 系运行时在手动 Stop 时把中断标记写进 transcript（user-role
// 的 "[Request interrupted by user]" / "…for tool use]"）。它是协议内部标记，不是用户
// 打的字——官方 UI 也不渲染；线程/归档/预览一律整条隐藏（R358，用户反馈）。中断这个
// 事实由 Trajectory 时间线的 aborted 步表达，气泡区不需要它。精确全等匹配，避免误伤
// 用户真打的内容。
export const INTERRUPT_MARKERS = new Set(["[Request interrupted by user]", "[Request interrupted by user for tool use]"]);
export function isInterruptMarker(m: ChatMsg): boolean {
  return m.role === "user" && !m.local && INTERRUPT_MARKERS.has(msgText(m));
}
export function isContextMaintenanceNotice(m: ChatMsg): boolean {
  return m.notice === "contextCompacted" || m.notice === "contextRenewed";
}
// Everything previews / row-times should skip: gateway heartbeat noise, hidden
// inter-session inputs, and the injected automation prompts above. Other injected
// prompts stay visible in the thread as compact rows.
export function isNoiseForPreview(m: ChatMsg): boolean {
  return isHeartbeatNoise(m)
    || m.summaryOnly === true
    || isContextMaintenanceNotice(m)
    || isScheduledCronUserMessage(m, msgText(m))
    || m.automation === "continuation"
    || isInterSessionUserMessage(m, msgText(m))
    || isInjectedPrompt(m)
    || isInterruptMarker(m);
}

export const windowNormalizeCache = new WeakMap<object, ChatMsg>();
export function normalizeForHistoryWindow(raw: unknown): ChatMsg {
  if (raw && typeof raw === "object") {
    const cached = windowNormalizeCache.get(raw);
    if (cached) return cached;
    const normalized = normalize(raw);
    windowNormalizeCache.set(raw, normalized);
    return normalized;
  }
  return normalize(raw);
}

// Count conversation messages after native display-run grouping. Public progress
// and tool rows travel with the reply so a long Run doesn't consume a page.
export function chatHistoryWindow(raw: unknown[], size: number, key: string) {
  const hidden = readIdSet(HIDDEN_PREFIX, key);
  let hasPageArtifact = false;
  for (let i = 0; i < raw.length; i += 1) {
    const row = raw[i] as { role?: unknown; content?: unknown; shoggoth?: { runId?: unknown } } | null;
    if (row?.role === "assistant" && row.shoggoth?.runId && Array.isArray(row.content)) {
      for (const part of row.content) {
        if ((part as { type?: unknown } | null)?.type === "page_artifact") {
          hasPageArtifact = true;
          break;
        }
      }
      if (hasPageArtifact) break;
    }
  }
  const projected = hasPageArtifact
    ? groupNativeUiHistory(raw.map((row, index) => ({
      ...(row as object), __historyIndex: index,
    }))).map(row => ({ index: row.__historyIndex as number, message: normalize(row) }))
    : raw.map((row, index) => ({ index, message: normalizeForHistoryWindow(row) }));
  const actionIds = hidden.size
    ? keyedChatMessages(projected.map(row => row.message)).map(({ item, key: renderKey }) => item.id || `local:${renderKey}`)
    : undefined;
  const visible = projected.filter(({ message: m }, index) =>
    (m.role === "user" || m.role === "assistant") && !m.notice && !isNoiseForPreview(m)
    && (!actionIds || !hidden.has(actionIds[index]))
    && (m.parts.some(part => (part.type === "text" && !part.activity && !!part.text?.trim()) || part.type === "page_artifact" || part.type === "html_attachment" || part.type === "canvas")
      || !!m.images?.length || !!m.files?.length || !!m.errorMessage));
  const first = visible[Math.max(0, visible.length - size)];
  if (!first) return { start: 0, count: 0, needsEarlier: true };
  let at = projected.indexOf(first);
  const priorVisible = new Set(visible.slice(0, -size).map(item => item.index));
  const runId = first.message.nativeRunId;
  while (at > 0) {
    const previous = projected[at - 1];
    const sameRun = runId && previous.message.nativeRunId === runId;
    if (!sameRun && (first.message.role === "user" || priorVisible.has(previous.index)
      || previous.message.role === "user" || previous.message.notice)) break;
    at--;
  }
  const boundary = projected[at].message;
  return { start: projected[at].index, count: visible.length,
    needsEarlier: at === 0 && (boundary.role !== "user" || boundary.promptResponse === true) };
}

// Cached transcripts and reset archives can contain thousands of raw rows.
// One extra visible message proves the boundary for an ordinary suffix.
// Native display runs may group across it, and hidden anonymous messages
// use occurrence keys, so retain the full projection for those cases.
export function chatHistoryPageStart(raw: unknown[], end: number, key: string, includeLeadingNoise = false): number {
  const size = CHAT_HISTORY_PAGE_SIZE;
  const offset = end - size * 2;
  if (offset > 0 && !readIdSet(HIDDEN_PREFIX, key).size) {
    const rows = raw.slice(offset, end);
    if (!rows.some(row => (row as { shoggoth?: { runId?: string } } | null)?.shoggoth?.runId)) {
      const window = chatHistoryWindow(rows, size, key);
      if (window.count > size && window.start > 0) return offset + window.start;
    }
  }
  const rows = end === raw.length ? raw : raw.slice(0, end);
  const { start } = chatHistoryWindow(rows, size, key);
  return includeLeadingNoise && start > 0 && !chatHistoryWindow(rows.slice(0, start), 1, key).count ? 0 : start;
}

export function rawHistoryId(raw: unknown): string {
  const row = raw as { id?: string | number; __openclaw?: { id?: string } };
  return String(row?.__openclaw?.id ?? row?.id ?? JSON.stringify(raw));
}
// One-line preview sanitizer: drop markdown DECORATION that reads as garbage in
// a single-line row ("**CTO Heartbeat 巡检**" → "CTO Heartbeat 巡检") without
// eating legitimate characters in prose ("C#", "a*b", snake_case): only paired
// emphasis/code wrappers and line-leading heading/quote markers are stripped.
export function stripPreviewMd(text: string): string {
  return text
    .replace(/```[a-zA-Z]*\s?/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|\*|_|`)(\S(?:[\s\S]*?\S)?)\1/g, "$2")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}
export function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
export function chatAgentDisplayName(agentId: string): string {
  if (agentId.toLowerCase().startsWith("hermes-")) {
    return agentId.slice("hermes-".length) || "default";
  }
  return cap(agentId);
}
export function shouldRefreshChatAvatars(pathname: string): boolean {
  return pathname === "/" || pathname === "/chat";
}
export function sessionName(s: SessionRow): string {
  return s.agentName || chatAgentDisplayName(agentOf(s.key)) || s.displayName || s.label || s.title || s.name || s.key;
}
// the part after the agent id ("main", "dashboard:…") shown as a quiet subtitle
export function sessionSub(s: SessionRow): string {
  const segs = String(s.key || "").split(":");
  return segs.slice(2).join(":") || segs[0] || "";
}
export type TFn = (key: string, opts?: Record<string, unknown>) => string;
export function friendlySessionLabel(s: SessionRow, t: TFn): string {
  return sessionDisplayTitle(s, t);
}
// 后台会话分类与列表可见性统一在 lib/sessionKind.ts。
// 子代理归入父会话的实时动态；控制命令保留完整记录，未读按可打开的会话计算。

// 思考强度等级名固定用英文标准名（不随界面语言切换）——模型技术参数统一英文，
// 与 gateway 的 /think <off|low|medium|high|xhigh> 协议词一致。
export const THINK_LEVEL_LABELS: Record<string, string> = {
  off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High",
  xhigh: "Extra high", extra_high: "Extra high", maximum: "Maximum", adaptive: "Adaptive", on: "On",
  // Hermes reasoning-effort vocabulary (none = thinking off sentinel)
  none: "Off", max: "Max", ultra: "Ultra",
};
export function relTime(ts: number | undefined, justNow: string): string {
  if (!ts) return "";
  const diff = Date.now() - ts;
  const m = Math.round(diff / 60000);
  if (m < 1) return justNow;
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return new Date(ts).toLocaleDateString();
}


// Cache the sessions list in localStorage so the agent list paints instantly on
// the next open (in-app nav AND app restart — the loopback origin :18799 is
// fixed, so localStorage persists). Seeded into state on mount, then overwritten
// wholesale by the live WS fetch (stale-while-revalidate).
// v1 did not distinguish Companion from ordinary conversations. Never restore
// its unmarked rows before the first authoritative session list arrives.
export const SESSIONS_CACHE_KEY = "shoggoth.chat.sessions.v2";
export function readSessionCache(): SessionRow[] {
  try {
    const raw = localStorage.getItem(SESSIONS_CACHE_KEY);
    const arr = raw ? JSON.parse(raw) : null;
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
export function writeSessionCache(rows: SessionRow[]): void {
  try {
    localStorage.setItem(SESSIONS_CACHE_KEY, JSON.stringify(rows));
  } catch {
    /* ignore quota / availability errors */
  }
}

// Last opened session, restored on the next mount so a reload/restart lands the
// user back where they were working instead of on whichever agent's heartbeat
// fired last (the old "most-recent activity" landing, kept only as fallback).
export const LAST_ACTIVE_KEY = "shoggoth.chat.lastActive.v1";
export function readLastActive(): string | null {
  try {
    return localStorage.getItem(LAST_ACTIVE_KEY);
  } catch {
    return null;
  }
}
export function writeLastActive(key: string): void {
  try {
    localStorage.setItem(LAST_ACTIVE_KEY, key);
  } catch {
    /* ignore quota / availability errors */
  }
}

// Per-agent sticky session choice: the left-list row keeps previewing/opening the session
// the user last opened for that agent（不随 rep/updatedAt 翻转回 main），until the user
// opens another one or a session of that agent receives a NEW (non-noise) message — then
// the row follows that session. Persisted so reloads keep the user's mental map stable.
// v2：v1 没有新鲜度门槛，被 gateway 重置/重放的旧消息广播污染过，直接弃用。
export const CHOSEN_SESSIONS_KEY = "shoggoth.chat.chosenSessions.v2";
export function readChosenSessions(): Record<string, string> {
  try {
    const raw = localStorage.getItem(CHOSEN_SESSIONS_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}
export function writeChosenSessions(map: Record<string, string>): void {
  try {
    localStorage.setItem(CHOSEN_SESSIONS_KEY, JSON.stringify(map));
  } catch {
    /* ignore quota / availability errors */
  }
}

// The gateway stamps SessionRow.updatedAt at session creation / sessions.patch only;
// messages arriving via a channel (e.g. Telegram delivery) never advance it, so a busy
// session can show a days-old time and sort wrong. We can't afford a chat.history per
// session, but whenever one IS loaded we learn its true last-message time and remember
// it here (key -> ms epoch), then raise updatedAt by it on every list fetch. Accuracy
// grows as you browse and persists across reloads.
// v2：v1 时代持久化的是含心跳/工具段/错误的 raw 最后消息时间，且存储单调只增（永不回落）——
// 跑过旧版的机器里那些虚高值会永久污染真实时间排序（点击进出位置来回跳）。升版本整体废弃 v1。
export const ACTIVITY_KEY = "shoggoth.chat.activity.v2";
try { localStorage.removeItem("shoggoth.chat.activity.v1"); } catch { /* ignore */ }
export function readActivity(): Record<string, number> {
  try {
    const raw = localStorage.getItem(ACTIVITY_KEY);
    const obj = raw ? JSON.parse(raw) : null;
    return obj && typeof obj === "object" ? (obj as Record<string, number>) : {};
  } catch {
    return {};
  }
}
export function recordActivity(key: string, at: number): void {
  if (!key || !(at > 0)) return;
  try {
    const map = readActivity();
    if ((map[key] ?? 0) >= at) return;
    map[key] = at;
    localStorage.setItem(ACTIVITY_KEY, JSON.stringify(map));
  } catch {
    /* ignore quota / availability errors */
  }
}

// Assistant replies and incoming channel messages count; injected cron prompts do not.
export function isUnreadReply(key: string, m: ChatMsg): boolean {
  return (m.role === "assistant" || sessionKindOf(key) === "channel" && m.role === "user" && !m.local)
    && !m.pending && !isNoiseForPreview(m)
    && !!(!isHeartbeatAckText(lastText(m.parts)) || m.parts.some(p => p.type === "canvas" || p.type === "page_artifact" || p.type === "html_attachment") || m.images?.length || m.files?.length);
}
export function latestUserIndex(messages: ChatMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user" && !isInjectedPrompt(messages[i])) return i;
  }
  return -1;
}
export function isTurnReply(message: ChatMsg): boolean {
  return message.role === "assistant" && !message.local && !message.automation
    && !message.proactiveNoticeId && !message.backgroundReport;
}
export function latestUnreadReplyTime(key: string, messages: ChatMsg[]): number {
  return messages.reduce((latest, m) => isUnreadReply(key, m) ? Math.max(latest, m.ts ?? 0) : latest, 0);
}
export function latestHistoryPreview(messages: ChatMsg[]): { text: string; ts: number } {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if ((m.role !== "user" && m.role !== "assistant") || isNoiseForPreview(m)) continue;
    if (m.agentGreeting) return { text: msgText(m), ts: m.ts ?? 0 };
    const raw = lastText(m.parts);
    const replyPart = m.role === "assistant" && /(?:注释|Annotation)\s*\d/iu.test(raw) ? lastTextPart(m.parts) : undefined;
    const text = stripPreviewMd(m.role === "user" ? readableAnnotationText(raw)
      : replyPart ? readableAnnotationReply(raw, indexChatAnnotations(messages).replies.get(replyPart)) : raw);
    if (text) return { text: m.isError || m.stopReason === "error" ? `⚠ ${text}` : text, ts: m.ts ?? 0 };
  }
  return { text: "", ts: 0 };
}

// Per-session client-side message-id sets (hidden = locally deleted, pinned), keyed
// by session key in localStorage. Like upstream's deleted-messages/pinned-messages.
export const HIDDEN_PREFIX = "shoggoth.chat.hidden.";
export const PINNED_PREFIX = "shoggoth.chat.pinned.";
export function readIdSet(prefix: string, key: string): Set<string> {
  try {
    const raw = localStorage.getItem(prefix + key);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) && arr.length ? new Set(arr) : new Set();
  } catch {
    return new Set();
  }
}
export function writeIdSet(prefix: string, key: string, set: Set<string>): void {
  try {
    if (set.size) localStorage.setItem(prefix + key, JSON.stringify([...set]));
    else localStorage.removeItem(prefix + key);
  } catch {
    /* ignore */
  }
}

export function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        const cc = c as { type?: string; text?: string; thinking?: string };
        const page = normalizeNativePagePart(c);
        if (page) return nativePageSummary(page);
        return legacyUiFallbackText(c) ?? cc?.text ?? cc?.thinking ?? "";
      })
      .join("");
  }
  if (content && typeof content === "object") {
    const cc = content as { text?: string };
    if (typeof cc.text === "string") return cc.text;
  }
  return "";
}

// claude-cli 通道（agentRuntime:claude-cli 的模型，如 claude-opus-4-8）的历史是
// Anthropic 原生方言，块名与 pi-ai 通道不同：工具结果是 snake_case 的
// `tool_result`（字段 content/is_error/name），且并行调用的结果落成 role:"user"
// 的独立消息。normalize 按块形状归一，两种方言渲染成同一套 parts。
export function isToolResultBlock(b: unknown): boolean {
  const t = (b as { type?: string } | null)?.type;
  return t === "tool_result" || t === "toolResult";
}
// tool_result 的 content：字符串直接用；数组（Anthropic 允许 text/image 混排）拼 text 块。
export function toolResultBlockText(b: unknown): string {
  const c = (b as { content?: unknown } | null)?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((x) => (typeof (x as { text?: string })?.text === "string" ? (x as { text: string }).text : "")).join("");
  return "";
}

export function toolResultBlockDuration(b: unknown): number | undefined {
  const duration = (b as { durationS?: unknown } | null)?.durationS;
  return typeof duration === "number" && duration > 0 && duration < 3600 ? duration : undefined;
}

export function toolResultBlockArgs(b: unknown): unknown {
  const value = b as { arguments?: unknown; args?: unknown; input?: unknown } | null;
  return value?.arguments ?? value?.args ?? value?.input;
}

export function planEntriesFromBlock(b: unknown): PlanEntry[] {
  const entries = (b as { planEntries?: unknown } | null)?.planEntries;
  if (!Array.isArray(entries)) return [];
  return entries.map((entry) => {
    if (!entry || typeof entry !== "object") return null;
    const value = entry as { content?: unknown; step?: unknown; status?: unknown };
    const content = typeof value.content === "string" ? value.content
      : typeof value.step === "string" ? value.step : "";
    if (!content) return null;
    return {
      content,
      status: typeof value.status === "string" ? value.status : "pending",
    };
  }).filter((entry): entry is PlanEntry => entry !== null);
}

// Raw gateway message → normalized ChatMsg.
// The gateway records a failed turn (stopReason "error") as a placeholder assistant
// message whose ONLY content is this fixed string, with the real cause carried on
// `errorMessage` (e.g. "401 … api key … invalid"). Treat it as non-renderable so the
// errorMessage swap below surfaces the actual error instead of this opaque text.
export const STREAM_ERROR_FALLBACK_TEXT = "[assistant turn failed before producing content]";

export function knownInputEstimate(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function publishedHtmlAttachment(block: unknown): Part["htmlAttachment"] {
  if (!block || typeof block !== "object" || !("type" in block) || block.type !== "attachment" || !("attachment" in block)) return;
  const file = block.attachment as { kind?: unknown; mimeType?: unknown; artifactId?: unknown; label?: unknown } | null;
  if (file?.kind !== "document" || typeof file.mimeType !== "string" || file.mimeType.split(";")[0].trim().toLowerCase() !== "text/html"
    || typeof file.artifactId !== "string" || !/^artifact_managed_media_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(file.artifactId)) return;
  return { artifactId: file.artifactId, label: typeof file.label === "string" ? file.label : "" };
}

export function normalize(raw: any): ChatMsg {
  if (raw?.__archiveDivider) return { role: "system", parts: [], divider: raw.__archiveDivider };
  // Custom display records belong to the assistant's output. In particular,
  // empty nested-tool receipts must not become user boundaries between an
  // outer call and its result, or enter the user's attachment-cache lookup.
  let role = raw?.role === "custom" ? "assistant"
    : raw?.role === "assistant" || raw?.role === "toolResult" || raw?.role === "system"
    ? raw.role
    : "user";
  // OpenClaw projects Cron inputs as forwarded assistant messages, stripping
  // their text envelope. Restore input semantics before visibility, unread and
  // turn folding; real replies do not carry this producer/boundary combination.
  if (role === "assistant" && raw?.__openclaw?.turnBoundary === true
    && raw?.provenance?.kind === "internal_system" && raw.provenance.sourceTool === "cron") role = "user";
  // claude-cli 通道：并行工具调用的结果是 role:"user" 且 content 全为 tool_result 块的
  // 消息。不归一的话它会渲染成右侧空白用户气泡，还会被图片回填按「空文本」缓存键
  // 错配上历史旧图（幽灵图片）。只在全块都是 tool_result 时才转，混排保持 user。
  const rawContent = raw?.content;
  if (role === "user" && Array.isArray(rawContent) && rawContent.length && rawContent.every(isToolResultBlock)) {
    role = "toolResult";
  }
  const preambleIds = openClawPreambleIds(raw);
  const sourceEventId = raw?.shoggoth?.sourceEventId;
  const continuationSource = (raw?.role === "user" || raw?.role === "assistant") && raw.role === role
    && raw.shoggoth?.nativeUiVersion === 1 && raw.shoggoth.source === "chat"
    && raw.shoggoth.uiDisplayRunId === undefined
    && raw.shoggoth.contextExcluded === false && raw.shoggoth.promptResponse !== true && !raw.provenance
    && typeof raw.shoggoth.runId === "string" && typeof sourceEventId === "string" && raw.id === sourceEventId
    && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(sourceEventId)
    ? { eventId: sourceEventId, hasAttachments: Array.isArray(raw.shoggoth.attachments) && raw.shoggoth.attachments.length > 0 }
    : undefined;
  const base: ChatMsg = {
    role,
    errorCode: typeof raw?.errorCode === "string" ? raw.errorCode : undefined,
    canCompactAndContinue: raw?.shoggoth?.canCompactAndContinue === true || undefined,
    contextRecoverySourceRunId: typeof raw?.shoggoth?.contextRecoverySourceRunId === "string"
      ? raw.shoggoth.contextRecoverySourceRunId : undefined,
    requiredInputTokens: knownInputEstimate(raw?.shoggoth?.requiredInputTokens),
    summaryOnly: role === "system" && (raw?.shoggoth?.source === "compaction"
      || /^(?:native-compaction-(?:advisory-)?|compaction-)[0-9a-f]{64}$/u.test(raw?.shoggoth?.runId ?? "")) || undefined,
    openclawPreambleIds: preambleIds.length ? preambleIds : undefined,
    openclawPreambleKey: preambleIds.length === 1 ? openClawPreambleKey(raw.__openclaw.runId, preambleIds[0]) : undefined,
    parts: [],
    explicitTurnBoundaries: raw?.explicitTurnBoundaries === true
      || (typeof raw?.historySource === "string" && raw.historySource.length > 0) || undefined,
    automation: raw?.automation === "continuation" ? "continuation"
      : raw?.automation === "cron" || (role === "user" || role === "system") && raw?.shoggoth?.source === "cron" ? "cron" : undefined,
    proactiveNoticeId: typeof raw?.shoggoth?.proactiveNotice?.id === "string" ? raw.shoggoth.proactiveNotice.id : undefined,
    backgroundReport: role === "assistant" && typeof raw?.shoggoth?.backgroundTaskReport?.taskId === "string"
      ? raw.shoggoth.backgroundTaskReport as BackgroundTaskReportMeta : undefined,
    nativeDisplayId: raw?.shoggoth?.nativeUiVersion === 1 && typeof raw.shoggoth.displayId === "string" ? raw.shoggoth.displayId : undefined,
    nativeRunId: raw?.shoggoth?.nativeUiVersion === 1 && typeof raw.shoggoth.runId === "string" ? raw.shoggoth.runId : undefined,
    promptResponse: role === "user" && raw?.shoggoth?.promptResponse === true ? true : undefined,
    promptRequestId: typeof raw?.shoggoth?.promptRequestId === "string" ? raw.shoggoth.promptRequestId : undefined,
    promptQuestion: typeof raw?.shoggoth?.promptQuestion === "string" ? raw.shoggoth.promptQuestion : undefined,
    activityRunId: typeof raw?.__openclaw?.runId === "string" && raw.__openclaw.runId.trim() ? raw.__openclaw.runId : undefined,
    canonicalSourceEventId: raw?.shoggoth?.contextExcluded !== true && typeof raw?.shoggoth?.sourceEventId === "string" ? raw.shoggoth.sourceEventId : undefined,
    continuationSource,
    groupContinuation: role === "assistant" && raw?.shoggoth?.contextExcluded === true
      && typeof raw.shoggoth.groupContinuation?.groupId === "string"
      && typeof raw.shoggoth.groupContinuation.ownerScope === "string"
      && typeof raw.shoggoth.groupContinuation.sourceEventId === "string" ? raw.shoggoth.groupContinuation : undefined,
    sourceEventIds: Array.isArray(raw?.shoggoth?.sourceEventIds) ? raw.shoggoth.sourceEventIds.filter((id: unknown) => typeof id === "string") : undefined,
    id: raw?.__openclaw?.id ?? (typeof raw?.id === "string" ? raw.id : undefined),
    idempotencyKey: typeof raw?.idempotencyKey === "string" ? raw.idempotencyKey
      : typeof raw?.__openclaw?.idempotencyKey === "string" ? raw.__openclaw.idempotencyKey : undefined,
    inspirationSendOperationId: typeof raw?.shoggoth?.inspirationSendOperationId === "string"
      ? raw.shoggoth.inspirationSendOperationId : undefined,
    ts: typeof raw?.timestamp === "number" ? raw.timestamp : undefined,
    turnTiming: turnElapsedMs(raw?.shoggoth?.turnTiming?.startedAt, raw?.shoggoth?.turnTiming?.finishedAt) != null
      ? { startedAt: raw.shoggoth.turnTiming.startedAt, finishedAt: raw.shoggoth.turnTiming.finishedAt } : undefined,
    model: raw?.model,
    provider: raw?.provider,
    usage: raw?.usage,
    responseMetadata: raw?.responseMetadata,
    stopReason: raw?.stopReason,
    errorMessage: raw?.errorMessage,
    toolName: raw?.toolName,
    isError: raw?.isError === true,
    provenance: raw?.provenance && typeof raw.provenance === "object" ? raw.provenance : undefined,
    notice: ["modelSwitch", "runInterrupted", "followUpCreated", "scheduleSaved", "tasksSaved", "contextCompacted", "contextRenewed", "processComplete"].includes(raw?.notice) ? raw.notice : undefined,
  };
  if (raw?.role === "custom" && (raw.display === false || raw.content === "")) return base;
  const media = normalizeOpenClawMediaFacts(raw?.__openclaw?.media);
  if (media.length) base.files = media;
  const nativeMedia = nativeChatMedia(raw?.shoggoth?.attachments);
  if (role === "user" && Array.isArray(raw?.shoggoth?.connectorSelection)) {
    base.connectorSelection = raw.shoggoth.connectorSelection.slice(0, 64).filter((item: unknown): item is string =>
      typeof item === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(item));
  }
  if (role === "user" && Array.isArray(raw?.shoggoth?.connectorSelectionSnapshot)) {
    base.connectorSelectionSnapshot = raw.shoggoth.connectorSelectionSnapshot.slice(0, 64).filter((item: any) =>
      item && typeof item.connectionId === "string" && typeof item.service === "string" && typeof item.label === "string"
      && Number.isSafeInteger(item.generation) && item.generation > 0);
  }
  // Previous choices remain historical facts; they never become new account scope.
  if (role === "user" && Array.isArray(raw?.shoggoth?.pluginSelection)) {
    base.legacyPluginSelection = raw.shoggoth.pluginSelection.slice(0, 4).filter((item: any) =>
      item && typeof item.installationId === "string" && Number.isSafeInteger(item.revision));
  }
  if (role === "user" && Array.isArray(raw?.shoggoth?.pluginSelectionSnapshot)) {
    base.legacyPluginSelectionSnapshot = raw.shoggoth.pluginSelectionSnapshot.slice(0, 4).filter((item: any) =>
      item && typeof item.installationId === "string" && Number.isSafeInteger(item.revision) && typeof item.packageName === "string"
      && (item.declaredVersion === null || typeof item.declaredVersion === "string"));
  }
  if (nativeMedia.attachments.length) base.nativeAttachments = nativeMedia.attachments;
  if (nativeMedia.images.length) base.images = nativeMedia.images;
  if (nativeMedia.files.length) base.files = nativeMedia.files;
  const interruptedApproval = role === "assistant" ? interruptedApprovalEntry(raw?.shoggoth?.interruptedApproval) : null;
  if (interruptedApproval) {
    base.parts = [{ type: "prompt", promptEntry: interruptedApproval }];
    return base;
  }
  if (role === "toolResult") {
    // pi-ai 通道：content=[{type:"text"}]、工具名在消息级 toolName；claude-cli 通道：
    // content=[{type:"tool_result", content, is_error, name}]，并行时一条消息多块。
    const trBlocks = Array.isArray(rawContent) ? rawContent.filter(isToolResultBlock) : [];
    base.parts = trBlocks.length
      ? trBlocks.map((b: any) => ({
          type: "toolResult" as const,
          text: toolResultBlockText(b),
          toolName: typeof b?.name === "string" ? b.name : raw?.toolName,
          toolCallId: typeof b?.toolCallId === "string" ? b.toolCallId
            : typeof raw?.toolCallId === "string" ? raw.toolCallId : undefined,
          toolArgs: toolResultBlockArgs(b),
          isError: typeof b?.is_error === "boolean" ? b.is_error
            : typeof raw?.isError === "boolean" ? raw.isError : undefined,
          durationS: toolResultBlockDuration(b),
          pluginAppCallId: validPluginAppCallId(b?.pluginAppCallId),
        }))
      : [{ type: "toolResult", text: contentToText(raw?.content), toolName: raw?.toolName,
          toolCallId: typeof raw?.toolCallId === "string" ? raw.toolCallId : undefined,
          isError: typeof raw?.isError === "boolean" ? raw.isError : undefined }];
    return base;
  }
  if (role === "user" || role === "system") {
    base.parts = [{ type: "text", text: contentToText(raw?.content) }];
    return base;
  }
  // assistant: split the content array into typed parts
  const content = raw?.content;
  const blocks = Array.isArray(content) ? content : content?.type === "attachment" ? [content] : null;
  // Keep the canonical message ID for read state, pins and history. Only the
  // native welcome event uses blank lines as bubble boundaries.
  if (base.canonicalSourceEventId === "agent-greeting" && base.id === base.canonicalSourceEventId
    && blocks?.length === 1 && blocks[0]?.type === "text" && typeof blocks[0].text === "string"
    && blocks[0].text.includes("\n\n")) {
    base.agentGreeting = true;
    base.parts = blocks[0].text.split("\n\n").map((text: string) => ({ type: "text", text }));
    return base;
  }
  if (blocks) {
    for (const c of blocks) {
      const cc = c as { type?: string; id?: unknown; toolCallId?: unknown; text?: string; thinking?: string; toolName?: string; name?: string; arguments?: unknown; args?: unknown; input?: unknown; is_error?: boolean; durationS?: unknown; planEntries?: unknown; pluginAppCallId?: unknown };
      const htmlAttachment = publishedHtmlAttachment(cc);
      const pageArtifact = normalizeNativePagePart(cc);
      const legacyUiText = pageArtifact ? null : legacyUiFallbackText(cc);
      if (pageArtifact) base.parts.push({ type: "page_artifact", pageArtifact, segmentId: pageArtifact.segmentId, sourceEventId: pageArtifact.sourceEventId });
      else if (legacyUiText) base.parts.push({ type: "text", text: legacyUiText,
        ...(typeof (cc as any).segmentId === "string" ? { segmentId: (cc as any).segmentId } : {}),
        ...(typeof (cc as any).sourceEventId === "string" ? { sourceEventId: (cc as any).sourceEventId } : {}) });
      else if (htmlAttachment) base.parts.push({ type: "html_attachment", htmlAttachment });
      else if (cc?.type === "thinking") base.parts.push({ type: "thinking", text: cc.thinking ?? "" });
      else if (cc?.type === "plan") {
        const planEntries = planEntriesFromBlock(cc);
        // Empty snapshots retire a previous plan and must survive history normalization.
        if (Array.isArray(cc.planEntries)) base.parts.push({ type: "plan", planEntries });
      }
      else if (cc?.type === "canvas") {
        const widget = normalizeChatCanvasWidgetPart(cc);
        base.parts.push(widget ?? { type: "canvas" });
      }
      // 工具调用块名三方言：pi-ai "toolCall"、claude-cli "toolcall"、Anthropic 标准 "tool_use"。
      else if (cc?.type === "toolCall" || cc?.type === "toolcall" || cc?.type === "tool_use") base.parts.push({
        type: "toolCall", toolName: cc.toolName ?? cc.name ?? "tool",
        toolCallId: typeof cc.id === "string" ? cc.id : typeof cc.toolCallId === "string" ? cc.toolCallId : undefined,
        toolArgs: cc.arguments ?? cc.args ?? cc.input });
      // claude-cli 通道把串行工具的结果直接嵌进 assistant 消息（pi-ai 是独立 toolResult 消息）。
      else if (isToolResultBlock(cc)) base.parts.push({
        type: "toolResult",
        text: toolResultBlockText(cc),
        toolName: typeof cc.name === "string" ? cc.name : undefined,
        toolCallId: typeof cc.toolCallId === "string" ? cc.toolCallId : undefined,
        toolArgs: toolResultBlockArgs(cc),
        isError: typeof cc.is_error === "boolean" ? cc.is_error : undefined,
        durationS: toolResultBlockDuration(cc),
        pluginAppCallId: validPluginAppCallId(cc.pluginAppCallId),
      });
      else if (typeof cc?.text === "string") base.parts.push({ type: "text", text: cc.text,
        ...(base.nativeDisplayId && (cc as { inspirationCitations?: unknown }).inspirationCitations
          ? { inspirationCitations: inspirationCitations((cc as { inspirationCitations?: unknown }).inspirationCitations) } : {}),
        ...((cc as any).activity === true ? { activity: true } : {}),
        ...(typeof (cc as any).segmentId === "string" ? { segmentId: (cc as any).segmentId } : {}),
        ...(typeof (cc as any).sourceEventId === "string" ? { sourceEventId: (cc as any).sourceEventId } : {}) });
    }
  } else if (content && typeof content === "object" && (content as { type?: unknown }).type === "canvas") {
    const widget = normalizeChatCanvasWidgetPart(content);
    base.parts.push(widget ?? { type: "canvas" });
  } else if (typeof content === "string") {
    base.parts.push({ type: "text", text: content });
  }
  const watch = raw?.shoggoth?.proactiveNotice;
  if (role === "assistant" && watch?.kind === "condition_watch" && base.proactiveNoticeId) {
    const part = base.parts.find(p => p.type === "text" && typeof p.text === "string");
    if (part?.text) {
      const presented = watchMessage(part.text, watch, raw.shoggoth.watchFiles);
      part.text = presented.text;
      base.watchDetails = presented.details;
    }
  }
  // A failed/aborted turn often arrives as content:[{type:"text",text:""}] — an
  // empty string, NOT an empty array — with the real cause only in errorMessage
  // (e.g. "LLM idle timeout (120s): no response from model" from a stalled model).
  // That empty text part makes parts.length>0, so the old `!parts.length` guard
  // missed it and the bubble rendered blank. Surface errorMessage whenever nothing
  // renderable was produced, replacing the empty part(s), and flag it so it renders
  // as an error bubble instead of a silent blank.
  const hasRenderable = base.parts.some(
    (p) =>
      p.type === "toolCall" ||
      p.type === "toolResult" ||
      (p.type === "plan" && !!p.planEntries?.length) ||
      p.type === "canvas" || p.type === "page_artifact" || p.type === "html_attachment" ||
      (!!p.text?.trim() && p.text.trim() !== STREAM_ERROR_FALLBACK_TEXT),
  );
  if (base.parts.some(part => part.type === "page_artifact") && typeof raw?.errorMessage === "string") {
    base.parts.push({ type: "text", text: `⚠ ${raw.errorMessage}`, segmentId: `${base.nativeDisplayId}:terminal-error` });
  }
  if (!hasRenderable && raw?.errorMessage) {
    base.parts = [...base.parts.filter((part) => part.type === "plan"), { type: "text", text: raw.errorMessage }];
    base.isError = true;
  }
  return base;
}

// Live tool entries streamed during a turn (gateway `agent`/`session.tool` events,
// stream==="tool", phases start|update|result). Tracked per session, rendered as
// tool cards on the in-progress assistant bubble alongside the streaming text.
// (Reasoning/thinking is NOT streamed — only tools + answer text are — so it still
// arrives only with the final message; see the `final` reload-on-final handler.)
export interface ToolEntry {
  id: string;
  name: string;
  args?: unknown; // call arguments (from the `start` phase) → rendered in the card title
  phase?: "start" | "update" | "result";
  output?: string; // partial output does not imply completion
  pluginAppCallId?: string;
  isError?: boolean; // the tool failed
  diff?: { path: string; oldText: string; newText: string }; // write/patch file-edit diff
  diffText?: string; // unified diff text (Hermes gateway inline_diff)
  durationS?: number; // runtime seconds (Hermes gateway tool.complete)
}
export function formatToolOutput(v: unknown): string {
  if (v == null) return "";
  let s: string;
  if (typeof v === "string") s = v;
  else {
    try {
      s = JSON.stringify(v, null, 2);
    } catch {
      s = String(v);
    }
  }
  return s.length > 4000 ? s.slice(0, 4000) + "\n…" : s;
}
// Heuristic "product view" of a tool result: turn a JSON blob into one human line
// (prefer message/title/summary/status; arrays → count + first items). Returns null
// when there's nothing better than the raw text (the card then shows raw only).
export function formatToolResultSummary(text?: string): string | null {
  const raw = (text ?? "").trim();
  if (!raw) return null;
  if (!(raw.startsWith("{") || raw.startsWith("["))) {
    return raw.length <= 200 ? null : raw.slice(0, 200) + "…";
  }
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null; // truncated/partial JSON — keep the raw view only
  }
  if (Array.isArray(obj)) {
    const head = obj.slice(0, 3).map((x) => (typeof x === "string" ? x : (x as Record<string, unknown>)?.title || (x as Record<string, unknown>)?.name || (x as Record<string, unknown>)?.id || "…"));
    return obj.length ? `${obj.length} 项:${head.join("、")}${obj.length > 3 ? "…" : ""}` : "(空)";
  }
  if (obj && typeof obj === "object") {
    const o = obj as Record<string, unknown>;
    for (const k of ["message", "title", "summary"]) {
      if (typeof o[k] === "string" && (o[k] as string).trim()) return (o[k] as string).trim().slice(0, 240);
    }
    for (const arrKey of ["results", "items", "matches", "data"]) {
      if (Array.isArray(o[arrKey])) return `${(o[arrKey] as unknown[]).length} ${arrKey}`;
    }
    if (typeof o.status === "string") return `status: ${o.status}`;
    const keys = Object.keys(o);
    if (keys.length) return keys.slice(0, 4).map((k) => `${k}: ${typeof o[k] === "object" ? "…" : String(o[k]).slice(0, 32)}`).join(" · ");
  }
  return null;
}
export function toolEntryToPart(e: ToolEntry): Part {
  const base: Part =
    e.phase === "result" || (e.phase === undefined && (e.output != null || e.pluginAppCallId != null))
      ? { type: "toolResult", toolName: e.name, toolArgs: e.args, text: e.output, isError: e.isError }
      : { type: "toolCall", toolName: e.name, toolArgs: e.args };
  base.toolCallId = e.id;
  if (e.diff) base.diff = e.diff;
  if (e.diffText) base.diffText = e.diffText;
  if (e.durationS != null) base.durationS = e.durationS;
  if (e.pluginAppCallId) base.pluginAppCallId = e.pluginAppCallId;
  return base;
}
export function lastTextPart(parts: Part[]): Part | undefined {
  for (let i = parts.length - 1; i >= 0; i -= 1) if (parts[i].type === "text") return parts[i];
}
export function lastText(parts: Part[]): string {
  return lastTextPart(parts)?.text ?? "";
}
// pending assistant parts = [live tool cards…, streaming text, interaction cards].
// A text part is always present (even empty) so the blinking cursor has somewhere
// to sit. Interaction cards follow the text the runtime wrote before requesting them.
export function composePendingParts(
  tools: ToolEntry[],
  text: string,
  thinking = "",
  plan: PlanEntry[] = [],
  prompts: ChatPromptEntry[] = [],
  canvas: Part[] = [],
): Part[] {
  return [
    ...(plan.length ? [{ type: "plan", planEntries: plan } as Part] : []),
    ...(thinking.trim() ? [{ type: "thinking", text: thinking } as Part] : []),
    ...tools.map(toolEntryToPart),
    ...canvas,
    { type: "text", text },
    ...prompts.map((pe) => ({ type: "prompt", promptEntry: pe } as Part)),
  ];
}
// The streaming tail: only interaction cards may follow it.
export function isPendingTailPart(parts: Part[], index: number): boolean {
  return parts.slice(index + 1).every((part) => part.type === "prompt");
}

export function applyNativeUiDelta(prev: ChatMsg[], raw: any, tools: ToolEntry[], thinking: string, plan: PlanEntry[], prompts: ChatPromptEntry[], finalReply?: boolean): ChatMsg[] {
  const norm = normalize({ ...raw, role: "assistant" });
  const process = composePendingParts(tools, "", thinking, plan).filter(part => part.type !== "text");
  const cards = prompts.map((pe) => ({ type: "prompt", promptEntry: pe } as Part));
  const message = { ...norm, parts: [...process, ...norm.parts, ...cards], pending: true, keepLiveLayout: true, finalReplyStreaming: finalReply };
  const out: ChatMsg[] = []; let inserted = false;
  let boundary = -1;
  for (let index = 0; index < prev.length; index++) if (prev[index].role === "user") boundary = index;
  prev.forEach((value, index) => {
    if (index > boundary && value.role === "assistant" && (value.pending || value.nativeRunId === norm.nativeRunId)) {
      if (!inserted) { out.push({ ...message, ts: value.ts ?? norm.ts, finalReplyStreaming: finalReply ?? value.finalReplyStreaming }); inserted = true; }
    } else out.push(value);
  });
  if (!inserted) out.push(message); return out;
}

export function canvasPartsFromContent(content: unknown): Part[] {
  return normalizeChatCanvasWidgetParts(content).map((part) => part ?? { type: "canvas" });
}

// streaming: update the accumulated text of the trailing pending assistant, keeping
// any live tool cards already attached to it.
export function applyDelta(
  prev: ChatMsg[],
  text: string,
  tools: ToolEntry[],
  thinking = "",
  plan: PlanEntry[] = [],
  prompts: ChatPromptEntry[] = [],
  canvas: Part[] = [],
  finalReply?: boolean,
): ChatMsg[] {
  const out = prev.slice();
  for (let i = out.length - 1; i >= 0; i -= 1) {
    if (out[i].role === "assistant" && out[i].pending) {
      const cur = lastText(out[i].parts);
      const next = mergeLiveText(cur, text);
      const liveCanvas = canvas.length ? canvas : out[i].parts.filter((part) => part.type === "canvas");
      out[i] = { ...out[i], parts: composePendingParts(tools, next, thinking, plan, prompts, liveCanvas),
        finalReplyStreaming: next.trim() ? finalReply ?? out[i].finalReplyStreaming : undefined };
      return out;
    }
  }
  for (let i = 0; i < out.length; i += 1) {
    if (out[i].keepLiveLayout) out[i] = { ...out[i], keepLiveLayout: false };
  }
  return [...out, { role: "assistant", parts: composePendingParts(tools, text, thinking, plan, prompts, canvas), pending: true,
    finalReplyStreaming: text.trim() ? finalReply : undefined }];
}
// A streamed tool lifecycle event mutated `tools`; re-render the pending assistant
// (creating one if the turn started outside our own send), keeping its streamed text.
export function applyToolStream(prev: ChatMsg[], tools: ToolEntry[], thinking = "", plan: PlanEntry[] = [], prompts: ChatPromptEntry[] = []): ChatMsg[] {
  const out = prev.slice();
  for (let i = out.length - 1; i >= 0; i -= 1) {
    if (out[i].role === "assistant" && out[i].pending) {
      const native = out[i].parts.some(part => part.type === "page_artifact");
      const canvas = out[i].parts.filter((part) => part.type === "canvas");
      out[i] = { ...out[i], parts: native
        ? [...composePendingParts(tools, "", thinking, plan).filter(part => part.type !== "text"),
          ...out[i].parts.filter(part => part.type === "text" || part.type === "page_artifact"),
          ...prompts.map((pe) => ({ type: "prompt", promptEntry: pe } as Part))]
        : composePendingParts(tools, lastText(out[i].parts), thinking, plan, prompts, canvas) };
      return out;
    }
  }
  for (let i = 0; i < out.length; i += 1) {
    if (out[i].keepLiveLayout) out[i] = { ...out[i], keepLiveLayout: false };
  }
  return [...out, { role: "assistant", parts: composePendingParts(tools, "", thinking, plan, prompts), pending: true }];
}
export function settlePendingAssistant(prev: ChatMsg[], liveSteps?: TurnStep[], nativeRunId?: string): ChatMsg[] {
  const terminalSteps = liveSteps ? visibleTimelineSteps(liveSteps)
    .map((step) => ["running", "pending"].includes(step.status) ? { ...step, status: "aborted" as const } : step) : undefined;
  let boundary = -1;
  prev.forEach((message, index) => { if (message.role === "user") boundary = index; });
  return prev.flatMap((message, index) => {
    if (message.role !== "assistant" || !message.pending) return [message];
    let parts = message.parts.filter((part) => part.type !== "prompt"
      && (part.type !== "text" || !!part.text?.trim()));
    // Only this user tail owns the live process. Freeze it before a later run
    // replaces the session's timeline, including when the terminal event was lost.
    const steps = index > boundary ? terminalSteps : undefined;
    if (steps?.length) parts = [{ type: "timeline", steps },
      ...parts.filter((part) => !["thinking", "toolCall", "toolResult", "plan", "timeline"].includes(part.type))];
    // A stop receipt can arrive before the terminal event/history. Keep the
    // visible text and process in place while retiring prompts and empty cursors.
    const owner = message.nativeRunId ?? nativeRunId;
    const hasText = parts.some(part => part.type === "text");
    return parts.length || message.images?.length || message.files?.length
      ? [{ ...message, nativeRunId: owner, parts, pending: false,
        settledPending: (!!owner && hasText) || !steps?.some(step => step.kind === "status"), keepLiveLayout: true }] : [];
  });
}
export function retainLiveLayout(previous: ChatMsg[], history: ChatMsg[]): ChatMsg[] {
  const textOf = (message: ChatMsg) => message.parts.filter((part) => part.type === "text").map((part) => part.text ?? "").join("");
  const remaining = new Map<string, number>();
  for (const message of previous) {
    if (message.role !== "assistant" || !message.keepLiveLayout) continue;
    const text = textOf(message);
    if (text.trim()) remaining.set(text, (remaining.get(text) ?? 0) + 1);
  }
  const next = history.slice();
  // Match from the tail, consuming each occurrence once. Canonical ids and
  // timestamps stay intact; an older identical reply keeps history optimization.
  for (let index = next.length - 1; index >= 0 && remaining.size; index -= 1) {
    const message = next[index];
    if (message.role !== "assistant") continue;
    const text = textOf(message);
    const count = remaining.get(text) ?? 0;
    if (!count) continue;
    next[index] = { ...message, keepLiveLayout: true };
    if (count === 1) remaining.delete(text);
    else remaining.set(text, count - 1);
  }
  // Status-only stopped turns have no assistant text to match. Keep their
  // in-memory receipt only while the canonical history has the same user tail.
  const previousUser = [...previous].reverse().find((message) => message.role === "user");
  const historyUser = [...history].reverse().find((message) => message.role === "user");
  const sameUser = previousUser && historyUser && (previousUser.id && historyUser.id
    ? previousUser.id === historyUser.id
    : previousUser.ts != null && previousUser.ts === historyUser.ts && textOf(previousUser) === textOf(historyUser));
  const previousUserIndex = previousUser ? previous.indexOf(previousUser) : -1;
  if (sameUser) for (const message of previous.slice(previousUserIndex + 1)) {
    if (message.role === "assistant" && message.keepLiveLayout && !textOf(message).trim()
      && message.parts.some((part) => part.type === "timeline" && part.steps?.some((step) => step.kind === "status"))
      && (!message.nativeRunId || !history.some(item => item.nativeRunId === message.nativeRunId && item.role === "assistant" && !item.notice))) {
      next.push(message);
    }
  }
  return next;
}
export function finalizeAssistant(prev: ChatMsg[], finalMsg: any, streamedTextOverride?: string, preserveLiveProcess = false, terminal = false,
  { timing, interim }: { timing?: TurnTiming; interim?: { activityId?: number } } = {}): ChatMsg[] {
  // Normalize the completed turn the SAME way loadHistory does, so a streamed reply
  // renders identically to a reloaded one. The old path flattened content via
  // contentToText into a single text part, which dropped the thinking/text split:
  // a reasoning turn never rendered as a Reasoning card live — it only appeared
  // after switching agents away and back re-ran normalize. Reuse normalize to keep
  // the typed parts (thinking/toolCall/text) + the R14 empty-turn error handling.
  // (finalMsg may be a message object or a bare content value; force the assistant
  // role since normalize defaults unknown roles to "user".)
  const raw =
    finalMsg && typeof finalMsg === "object" && !Array.isArray(finalMsg)
      ? finalMsg.type === "canvas" || finalMsg.type === "attachment"
        ? { role: "assistant", content: finalMsg }
        : { ...finalMsg, role: "assistant" }
      : { role: "assistant", content: finalMsg };
  const norm = normalize(raw);
  if (timing?.finishedAt != null) norm.turnTiming = timing;
  if (interim) {
    norm.interimReply = true;
    norm.interimActivityId = interim.activityId;
  }
  const out = prev.slice();
  const isProcess = (part: Part) => ["thinking", "toolCall", "toolResult", "plan", "timeline"].includes(part.type);
  // A durable terminal observation may load the saved answer before the final
  // observer frame. Reconcile that exact Run instead of briefly appending a
  // second copy. Repeated wording from a different Run or commentary stays.
  if (terminal && norm.nativeRunId && norm.parts.length
    && norm.parts.every(part => part.type === "text" && !part.activity)) {
    const textOf = (message: ChatMsg) => message.parts.filter(part => part.type === "text").map(part => part.text ?? "").join("\n");
    const text = textOf(norm);
    let boundary = -1, existing = -1;
    out.forEach((message, index) => { if (message.role === "user") boundary = index; });
    for (let index = out.length - 1; index > boundary; index--) {
      const message = out[index];
      if (message.role === "assistant" && !message.pending && message.nativeRunId === norm.nativeRunId
        && !message.parts.some(part => part.type === "text" && part.activity) && text.trim() && textOf(message) === text) {
        existing = index; break;
      }
    }
    if (existing >= 0) {
      const ownsPending = (message: ChatMsg, index: number) => index > boundary && message.role === "assistant"
        && (message.pending || message.settledPending) && (!message.nativeRunId || message.nativeRunId === norm.nativeRunId);
      const saved = out[existing];
      const process = preserveLiveProcess && !saved.parts.some(isProcess)
        ? out.flatMap((message, index) => ownsPending(message, index) && index !== existing ? message.parts.filter(isProcess) : []) : [];
      return out.flatMap((message, index) => index === existing ? [{ ...saved, parts: [...process, ...saved.parts],
        pending: false, settledPending: false, keepLiveLayout: true,
        model: norm.model ?? saved.model, provider: norm.provider ?? saved.provider,
        usage: norm.usage ?? saved.usage, responseMetadata: norm.responseMetadata ?? saved.responseMetadata }]
        : ownsPending(message, index) ? [] : [message]);
    }
  }
  for (let i = out.length - 1; i >= 0; i -= 1) {
    if (out[i].role === "user") break;
    if (out[i].role === "assistant" && (out[i].pending || out[i].settledPending)) {
      if (streamedTextOverride !== undefined) {
        const streamed = out[i];
        const parts = streamed.parts.slice();
        let textIndex = -1;
        for (let partIndex = parts.length - 1; partIndex >= 0; partIndex -= 1) {
          if (parts[partIndex].type === "text") {
            textIndex = partIndex;
            break;
          }
        }
        const nextText = mergeLiveText(lastText(parts), streamedTextOverride);
        const progress = !terminal ? norm.parts.find(part => part.type === "text" && part.activity) : undefined;
        if (textIndex >= 0) parts[textIndex] = { ...parts[textIndex], ...progress, text: nextText };
        else parts.push({ type: "text", ...progress, text: nextText });
        out[i] = {
          ...streamed,
          ...norm,
          // A steered final is still the full runtime item. Preserve the already
          // projected live segment instead of replacing it with that full text.
          parts,
          pending: false,
          settledPending: false,
          keepLiveLayout: true,
          ts: norm.ts ?? streamed.ts ?? Date.now(),
        };
        return out;
      }
      const finalParts = norm.parts.some((part) => part.type !== "text" || !!part.text?.trim())
        ? norm.parts : out[i].parts;
      // Text-only final frames arrive before the canonical history. Keep the
      // live process here so its row does not disappear and then reappear when
      // that history arrives. A structured final already owns its process.
      const liveProcess = preserveLiveProcess && !finalParts.some(isProcess) ? out[i].parts.filter(isProcess) : [];
      out[i] = {
        ...norm,
        nativeDisplayId: norm.nativeDisplayId ?? out[i].nativeDisplayId,
        nativeRunId: norm.nativeRunId ?? out[i].nativeRunId,
        keepLiveLayout: true,
        // if the final frame carried nothing renderable, keep what streamed in
        parts: [...liveProcess, ...finalParts],
        model: norm.model ?? out[i].model,
        provider: norm.provider ?? out[i].provider,
        usage: norm.usage ?? out[i].usage,
        responseMetadata: norm.responseMetadata ?? out[i].responseMetadata,
        // Local-clock fallback: if the final frame carried no numeric timestamp
        // (some backends omit it / send an ISO string that normalize's number gate
        // drops), stamp the real moment this turn landed so the footer always has a
        // time. This is the actual receipt time, not a fabricated value.
        ts: norm.ts ?? out[i].ts ?? Date.now(),
      };
      return out;
    }
  }
  return norm.parts.length ? [...out, { ...norm, keepLiveLayout: true }] : out;
}

export function appendSteeringMessage(prev: ChatMsg[], text: string, nativeRunId?: string): ChatMsg[] {
  const out = prev.slice();
  for (let i = out.length - 1; i >= 0; i -= 1) {
    if (out[i].role === "assistant" && out[i].pending) {
      const hasContent = out[i].parts.some((part) => (
        part.type !== "text" || (part.text ?? "").length > 0
      ));
      if (hasContent) out[i] = { ...out[i], nativeRunId: out[i].nativeRunId ?? nativeRunId, pending: false,
        keepLiveLayout: !!nativeRunId || out[i].keepLiveLayout };
      else out.splice(i, 1);
      break;
    }
  }
  return [
    ...out,
    { role: "user", nativeRunId, parts: [{ type: "text", text }], ts: Date.now() },
    { role: "assistant", nativeRunId, parts: composePendingParts([], ""), pending: true },
  ];
}

export function canSteerActiveChat(
  capabilities: Pick<ChatCapabilities, "steer"> | undefined,
  runStatus: string | undefined,
  attachmentCount: number,
): boolean {
  return capabilities?.steer === true && runStatus === "running" && attachmentCount === 0;
}

// consecutive same-role messages collapse into one visual group.
export interface Group {
  role: ChatMsg["role"];
  msgs: ChatMsg[];
  ts?: number;
  annotations: ReturnType<typeof indexChatAnnotations>;
}

export function indexChatAnnotations(messages: ChatMsg[], known?: readonly ChatAnnotation[]) {
  const sent = new Map<Part, AnnotatedMessage>();
  const replies = new Map<Part, ChatAnnotation[]>();
  const byRun = new Map<string, ChatAnnotation[] | undefined>();
  let preceding: ChatAnnotation[] | undefined;
  for (const m of messages) {
    if (m.divider) { preceding = undefined; byRun.clear(); }
    const run = m.nativeRunId ?? m.activityRunId ?? m.localSendId;
    if (m.role === "user") {
      preceding = undefined;
      for (const p of m.parts) {
        const annotation = p.type === "text" && p.text && parseChatAnnotations(p.text, known);
        if (annotation) { sent.set(p, annotation); preceding ??= annotation.notes; }
      }
      if (run) byRun.set(run, preceding);
    } else if (m.role === "assistant" && !m.local && !m.backgroundReport && !m.proactiveNoticeId && !m.automation
      && !m.interimReply && !m.openclawPreambleKey && !isErrorTurn(m)
      && (m.finalReplyStreaming === true || (!m.pending && !m.settledPending))) {
      const notes = run && byRun.has(run) ? byRun.get(run) : preceding;
      if (notes) for (const part of m.parts) if (part.type === "text" && !part.activity) replies.set(part, notes);
    }
  }
  return { sent, replies };
}
// A failed assistant turn (stopReason "error", or the R14 isError swap). Used to
// collapse repeats below.
export function isErrorTurn(m: ChatMsg): boolean {
  return (m.role === "assistant" && (m.stopReason === "error" || m.isError === true))
    || (m.role === "system" && (m.errPrefix === "chat.errorPrefix" || m.errPrefix === "chat.sendFailed"));
}
// 「真实对话活动」正向判定 —— 列表时间/排序的唯一口径：用户真实发言，或 agent 成功产出的正文
// 回复。心跳/注入 prompt（isNoiseForPreview）与错误泡（isErrorTurn：402/限流/连接错误）都不算——
// 否则 agent 一收到心跳或错误就按其时间跳到列表前显示「刚刚」，点开却没有新对话。新增噪音类型
// 一律在这里挡，别再去各时间源加排除条件。注意：仅时间/排序用；副标题预览刻意不同——错误仍以
// ⚠ 前缀显示，让人一眼看到 agent 出错了。
export function isRealActivity(m: ChatMsg): boolean {
  if (m.role !== "user" && m.role !== "assistant") return false;
  if (isNoiseForPreview(m) || isErrorTurn(m)) return false;
  // assistant 还要求「说了话」（非空正文）：心跳轮的中间段是 thinking+toolCall、无正文
  // （[OpenClaw heartbeat poll] → 查板工具调用 → HEARTBEAT_OK ack）——ack 被上面的噪音判定排掉，
  // 但工具段不含心跳记号、单看无法识别，每 30 分钟把 agent 顶成「刚刚」。锚定正文后它自然不算；
  // 真实轮次最终都会落一条正文回复，时间锚到那条，分钟级无差。
  if (m.role === "assistant") {
    return m.parts.some((p) => p.type === "canvas" || p.type === "page_artifact" || p.type === "html_attachment" || (p.type === "text" && !!p.text?.trim()));
  }
  return true;
}
// Fold a run of consecutive IDENTICAL failed turns into one bubble carrying a ×N
// count. A scheduled agent whose model key/quota is dead red-bubbles on every wake
// (e.g. a 30-min heartbeat → dozens of identical "401 … key invalid" turns), which
// otherwise floods the thread. Distinct errors (different text) stay separate, each
// with its own count. Time advances to the latest occurrence. Operates on the
// already-filtered list, so heartbeat-prompt user turns between failures are gone →
// the failures are adjacent. Copies before mutating so React state isn't touched.
export function collapseErrorRuns(msgs: ChatMsg[]): ChatMsg[] {
  const out: ChatMsg[] = [];
  for (const m of msgs) {
    const prev = out[out.length - 1];
    if (prev && isErrorTurn(prev) && isErrorTurn(m) && msgText(prev) === msgText(m)) {
      prev.repeat = (prev.repeat ?? 1) + 1;
      prev.ts = m.ts ?? prev.ts;
      continue;
    }
    out.push({ ...m });
  }
  return out;
}

export function latestPageRevisions(messages: ChatMsg[]): ChatMsg[] {
  // A Page can be revised while the same Run is still streaming. History and
  // live output can both contain its publication events, even across a user
  // input boundary. Only fold drafts. Explicit sends may compare versions.
  const keyFor = (runId: string, page: NativePageArtifactPart) =>
    `${runId}\0${page.pageId}${page.segmentId?.startsWith("page-send:") ? `:${page.revision}` : ""}`;
  const latest = new Map<string, { revision: number; messageIndex: number; partIndex: number }>();
  let hasRevisions = false;
  for (const [messageIndex, message] of messages.entries()) {
    if (message.role !== "assistant" || !message.nativeRunId) continue;
    for (const [partIndex, { pageArtifact }] of message.parts.entries()) {
      if (!pageArtifact) continue;
      const key = keyFor(message.nativeRunId, pageArtifact);
      const previous = latest.get(key);
      if (previous) hasRevisions = true;
      if (!previous || pageArtifact.revision >= previous.revision) {
        latest.set(key, { revision: pageArtifact.revision, messageIndex, partIndex });
      }
    }
  }
  if (!hasRevisions) return messages;
  return messages.map((message, messageIndex) => {
    if (message.role !== "assistant" || !message.nativeRunId) return message;
    const parts = message.parts.filter(({ pageArtifact }, partIndex) => {
      const publication = pageArtifact && latest.get(keyFor(message.nativeRunId!, pageArtifact));
      return !publication || (publication.messageIndex === messageIndex && publication.partIndex === partIndex);
    });
    return parts.length === message.parts.length ? message : { ...message, parts };
  });
}

export function inputReports(history: ChatMsg[]) {
  const reports = new Map<string, { question: ChatMsg; items: ChatMsg[] }>();
  let waiting: ChatMsg | undefined;
  for (const m of history) {
    if (m.role === "user") waiting = undefined;
    if (m.role === "assistant" && m.promptRequestId && m.nativeRunId) waiting = m;
    if (waiting && m.id && m.backgroundReport) {
      const pair = JSON.stringify([waiting.nativeRunId, waiting.promptRequestId]);
      const block = reports.get(pair) ?? { question: waiting, items: [] };
      block.items.push(m);
      reports.set(pair, block);
    }
  }
  return reports;
}

// A pending form and its saved question are two representations of one event.
// Keep the editable form in its original slot, including after a window reopen.
export function projectInputReports(messages: ChatMsg[], reports?: ReturnType<typeof inputReports>, answering?: string): ChatMsg[] {
  const form = messages.find(m => m.pending && m.parts.some(p => p.type === "prompt"));
  const prompt = form?.parts.find(p => p.type === "prompt")?.promptEntry;
  const live = prompt && "version" in prompt && prompt.kind === "user_input" ? prompt : undefined;
  if (!live && !reports?.size) return messages;
  const saved = live && messages.find(m => m.role === "assistant" && m.nativeRunId === live.runId && m.promptRequestId === live.requestId);
  const ids = new Set(messages.map(m => m.id));
  // promptExpire can precede the submit receipt. Keep the existing publication
  // visible during that gap, without creating an answer from submitted text.
  const expired = !live && answering ? reports?.get(answering) : undefined;
  return messages.flatMap(m => {
    if (m.pending && expired && !ids.has(expired.question.id)) {
      const block = [expired.question, ...expired.items.filter(report => !ids.has(report.id))];
      return msgText(m) ? [m, ...block] : [...block, m];
    }
    if (saved && m === form) return [];
    const row = m === saved ? form! : m;
    const key = m === form && live ? live.requestId : m.promptRequestId;
    const runId = m === form && live ? live.runId : m.nativeRunId;
    const extra = key && runId && m.role === "assistant" ? reports?.get(JSON.stringify([runId, key]))?.items : undefined;
    return extra ? [row, ...extra.filter(report => !ids.has(report.id))] : [row];
  });
}

// Show the question immediately, then hand it off to Chat by its transcript
// identity. Repeated questions and manually attached images stay independent.
export function withCompanionQuestion(messages: ChatMsg[], panel: CompanionPanel): ChatMsg[] {
  if (!panel.question) return messages;
  const recorded = panel.userEventId && messages.some(message => message.role === "user"
    && message.canonicalSourceEventId === panel.userEventId);
  if (recorded && messages.at(-1)?.role !== "user") return messages;
  const rows = messages.slice();
  if (!recorded) {
    const pending = rows.findIndex(m => m.pending);
    rows.splice(pending < 0 ? rows.length : pending, 0, { role: "user", ts: panel.startedAt,
      parts: [{ type: "text", text: panel.question }] });
    if (pending >= 0) return rows;
  }
  if (rows.at(-1)?.role === "user") {
    rows.push({ role: "assistant", pending: true, parts: [{ type: "text", text: "" }] });
  }
  return rows;
}

export function groupMessages(msgs: ChatMsg[], knownNotes?: readonly ChatAnnotation[], tasks?: BackgroundTask[]): Group[] {
  const groups: Group[] = [];
  const messages = attachBackgroundCards(latestPageRevisions(msgs), tasks);
  const annotations = indexChatAnnotations(messages, knownNotes);
  // Published reminders are assistant bubbles with their own timestamp and actions.
  const standalone = (m: ChatMsg) => !!(m.divider || m.notice || m.proactiveNoticeId || m.backgroundReport
    || (m.role === "user" && (m.images?.length || m.files?.length)));
  const questions = new Map<string, ChatMsg>();
  for (let m of messages) {
    if (isContextMaintenanceNotice(m)) continue;
    const last = groups[groups.length - 1];
    if (m.nativeRunId && m.promptRequestId) {
      const pair = JSON.stringify([m.nativeRunId, m.promptRequestId]);
      if (m.role === "assistant") questions.set(pair, m);
      else if (m.promptResponse) {
        const question = questions.get(pair);
        if (question?.id && question !== last?.msgs.at(-1)) {
          m = { ...m, promptQuote: { id: question.id, text: question.promptQuestion || msgText(question) } };
        }
        questions.delete(pair);
      }
    }
    // Group consecutive same-role messages into one visual block — INCLUDING
    // toolResults (was excluded), so a turn's tool-output cards stack tightly in
    // one group with a single footer instead of each becoming a separate, spaced,
    // individually-footered group (matches OpenClaw's compact tool rendering).
    const previous = last?.msgs.at(-1);
    const run = m.nativeRunId ?? m.activityRunId;
    const previousRun = previous?.nativeRunId ?? previous?.activityRunId;
    // Identifiable assistant turns need their own activity footer even when no user message separates them.
    const differentTurn = m.role === "assistant" && (run && previousRun ? run !== previousRun
      : m.turnStartId && previous?.turnStartId && m.turnStartId !== previous.turnStartId);
    if (last && previous && last.role === m.role && !differentTurn && !standalone(previous) && !standalone(m)
      && !previous.backgroundCards?.some(task => !task.selection)) {
      last.msgs.push(m);
      // g.ts 保留组内 FIRST 条的时间，但只作 footer 的兜底：footer 实际显示组内最后一条
      // 「可见」消息的时间（见 footer 渲染处 footerTs）。被隐藏的 heartbeat 会让不同时间的
      // 同-role turn 相邻合并，纯 delivery-mirror 会话甚至整段历史合成一个组——此时组首时间
      // 可能比末条早数周，与列表/头部 badge（updatedAt≈末条活动）对不上，用户会误判数据丢失。
      last.ts = last.ts ?? m.ts;
    } else {
      groups.push({ role: m.role, msgs: [m], ts: m.ts, annotations });
    }
  }
  return groups;
}

// R339:把已完成回合的过程(thinking/toolCall/toolResult/plan parts)折成一个
// `timeline` part,挂到该回合首条 assistant 消息最前;被吸收的 parts 与纯
// toolResult 消息从流中移除,正文/错误 text part 原样保留。分段边界:user 消息、
// 分隔线/notice、本地 slash 结果、pending(直播轮 S2 另有实时管道)。
// 已知 Run ID 优先决定回合归属;只有缺少身份时才用 > 90s 的时间间隙兜底。
// heartbeat 等隐藏项会让 cron/delivery-mirror 历史中的不同回合同 role 消息
// 粘连,但同一个已知 Run 的慢工具/审批等待不能被间隙拆开。
export const TURN_GAP_MS = 90_000;
export type NativeTurnTimeline = TurnTimelineState & { nativeRunId?: string; timing?: TurnTiming; activityId?: number };
export function absorbTurnTimelines(msgs: ChatMsg[], lastLiveSteps?: TurnStep[], nativeTimeline?: NativeTurnTimeline): ChatMsg[] {
  msgs = msgs.filter(message => !message.summaryOnly);
  const observedRun = nativeTimeline?.nativeRunId;
  if (observedRun) {
    for (let index = msgs.length - 1; index >= 0; index -= 1) {
      const message = msgs[index];
      if (message.role === "user") break;
      if (message.role !== "assistant" || !message.pending) continue;
      if (!message.nativeRunId) {
        msgs = msgs.slice();
        msgs[index] = { ...message, nativeRunId: observedRun };
      }
      break;
    }
  }
  const nativeReplies = new Set(msgs.filter(m => m.role === "assistant" && !m.notice && !m.divider && m.nativeRunId)
    .map(m => m.nativeRunId));
  const inlineCompaction = (m: ChatMsg) => m.notice === "contextCompacted" && !!m.nativeRunId && nativeReplies.has(m.nativeRunId);
  const nativePending = (m: ChatMsg) => !!observedRun && m.nativeRunId === observedRun && m.pending === true;
  const isBoundary = (x: ChatMsg) => x.role === "user" || !!x.divider || (!!x.notice && !inlineCompaction(x)) || !!x.proactiveNoticeId || !!x.backgroundReport
    || x.local === true || (x.pending === true && !nativePending(x));
  const isProcessPart = (p: Part) => p.type === "thinking" || p.type === "toolCall" || p.type === "toolResult" || p.type === "plan";
  const out: ChatMsg[] = [];
  const trackCalls = (open: Set<string>, message: ChatMsg) => {
    for (const part of message.parts) if (part.toolCallId) {
      if (part.type === "toolCall") open.add(part.toolCallId);
      if (part.type === "toolResult") open.delete(part.toolCallId);
    }
  };
  let i = 0;
  while (i < msgs.length) {
    if (isBoundary(msgs[i])) {
      out.push(msgs[i]);
      i += 1;
      continue;
    }
    // 连续产出先按已知 Run 归属分段,缺少身份才用时间间隙兜底。
    const input = msgs[i - 1];
    const seg: ChatMsg[] = [msgs[i]];
    let runId = msgs[i].nativeRunId ?? msgs[i].activityRunId;
    const openToolIds = new Set<string>();
    trackCalls(openToolIds, msgs[i]);
    i += 1;
    while (i < msgs.length) {
      const prev = seg[seg.length - 1];
      const next = msgs[i];
      const nextRunId = next.nativeRunId ?? next.activityRunId;
      // A confirmed native steering/input reply remains a user bubble at
      // this position, but belongs to the same execution as its neighbors.
      const inRunInput = next.role === "user" && !!next.nativeRunId && next.nativeRunId === runId
        && !next.notice && !next.divider && !next.local;
      if (isBoundary(next) && !inRunInput) break;
      if (runId && nextRunId && runId !== nextRunId) break;
      const sameRun = !!runId && runId === nextRunId;
      // Backends with explicit turn boundaries persist real user boundaries (including Cron inputs).
      // Tool latency or a transport continuation inside that turn is not a new run.
      const explicitTurn = prev.explicitTurnBoundaries === true && msgs[i].explicitTurnBoundaries === true;
      const results = msgs[i].parts.filter(part => part.type === "toolResult");
      const completesCall = results.length > 0 && results.every(part => part.toolCallId && openToolIds.has(part.toolCallId));
      if (!sameRun && !explicitTurn && !completesCall && prev.ts && msgs[i].ts && msgs[i].ts! - prev.ts! > TURN_GAP_MS) break;
      runId ||= nextRunId;
      trackCalls(openToolIds, msgs[i]);
      seg.push(msgs[i]);
      i += 1;
    }
    const snapshot = observedRun && runId === observedRun ? nativeTimeline : undefined;
    const live = !!snapshot && snapshot.status !== "done" && snapshot.status !== "error" && seg.some(nativePending);
    // 带上「这个 part 属于哪条消息」的时间戳,供下面推算耗时(R350)。
    const partSeq: (TimelinePartLike & { ts?: number })[] = [];
    for (const sm of seg) {
      if (inlineCompaction(sm)) {
        partSeq.push({ type: "contextCompacted", segmentId: sm.id, ts: sm.ts });
      } else if (!snapshot || (!sm.pending && (!sm.keepLiveLayout || sm.id || sm.canonicalSourceEventId))) {
        for (const p of sm.parts) if (isProcessPart(p)) partSeq.push({ ...(p as TimelinePartLike), ts: sm.ts });
      }
    }
    // A stopped turn can have both older history and a retained live snapshot.
    const settledSnapshot = seg.flatMap((message) => message.parts).find((part) => part.type === "timeline" && part.steps?.length);
    const observed = visibleTimelineSteps(snapshot?.steps ?? settledSnapshot?.steps ?? [])
      .map(step => !live && ["running", "pending"].includes(step.status) ? { ...step, status: "aborted" as const } : step);
    if ((!partSeq.length && !observed.length) || !seg.some(sm => sm.role === "assistant" && !sm.notice)) {
      out.push(...seg);
      continue;
    }
    // R350:转录不存 per-tool 耗时,但每条消息有时间戳 → 用「结果消息时刻 − 发起调用
    // 的消息时刻」还原(与 cron 运行轨迹 R345 同一招)。配对口径与 stepsFromParts 一致
    // (FIFO,历史无 toolCallId)。同一条 assistant 消息里并行发起的多个工具共享起点
    // (偏保守);后端自带 durationS(Hermes)优先,负值/超 1h 的异常差值丢弃。
    const openCalls: (TimelinePartLike & { ts?: number })[] = [];
    for (const p of partSeq) {
      if (p.type === "toolCall") {
        openCalls.push(p);
      } else if (p.type === "toolResult") {
        const callIndex = p.toolCallId ? openCalls.findIndex(call => call.toolCallId === p.toolCallId) : 0;
        const call = callIndex >= 0 ? openCalls.splice(callIndex, 1)[0] : undefined;
        if (p.durationS == null && typeof call?.ts === "number" && typeof p.ts === "number") {
          const d = (p.ts - call.ts) / 1000;
          if (d > 0 && d < 3600) p.durationS = d;
        }
      }
    }
    const recoveredSteps = snapshot || settledSnapshot ? stepsFromParts(partSeq, { live }) : undefined;
    const steps = recoveredSteps ? mergeObservedTurnSteps(recoveredSteps, observed)
      : stepsFromParts(partSeq);
    // Legacy transports may only have message times. Use the input and reply
    // at the boundaries of this same turn, never the first and last tool.
    const reply = seg.at(-1);
    const inputRunId = input?.nativeRunId ?? input?.activityRunId;
    const startedAt = input?.role === "user" && (!inputRunId || inputRunId === runId) ? input.ts : undefined;
    const finishedAt = reply?.role === "assistant" && !reply.pending && !reply.settledPending
      && !reply.openclawPreambleKey && !msgs[i]?.pending
      && reply.parts.some(part => part.type === "canvas" || part.type === "page_artifact" || part.type === "html_attachment"
        || (part.type === "text" && !part.activity && part.text?.trim())) ? reply.ts : undefined;
    const timing = snapshot?.timing ?? seg.find(message => message.turnTiming)?.turnTiming ?? settledSnapshot?.turnTiming
      ?? (startedAt != null && finishedAt != null && turnElapsedMs(startedAt, finishedAt) != null
        ? { startedAt, finishedAt } : undefined);
    const turnStartId = seg.find(message => message.role === "assistant" && !message.notice)?.actionId;
    let attached = false;
    for (const sm of seg) {
      if (sm.role === "toolResult" || inlineCompaction(sm)) continue; // 内容已进 steps
      const rest = sm.parts.filter(p => !isProcessPart(p) && (!(snapshot || settledSnapshot) || p.type !== "timeline"));
      if (!attached && sm.role === "assistant") {
        out.push({ ...sm, turnStartId,
          parts: [{ type: "timeline", steps, liveTimeline: live, turnTiming: timing,
          recoveredSteps: live ? recoveredSteps : undefined,
          ...(sm.nativeRunId ? { segmentId: `native-activity:${sm.nativeRunId}` } : {}) }, ...rest] });
        attached = true;
      } else if (rest.length || sm.images?.length || sm.files?.length) {
        out.push({ ...sm, turnStartId, parts: rest });
      }
      // else:纯过程消息被吸收后只剩空壳 → 丢弃(回合 footer 取组尾消息,不受影响)
    }
  }
  // 最近一轮 stitch:history 是降级数据(无相位/耗时),刚结束那轮的直播步骤还在
  // 内存里 → 工具数吻合时,把线程里最后一条 timeline 换成富数据版(user/final/text
  // 步滤掉,与吸收版口径一致)。数目不吻合(转录截断/口径漂移)就保持降级,不硬贴。
  if (lastLiveSteps?.length) {
    const rich = visibleTimelineSteps(lastLiveSteps);
    const richTools = rich.filter((s) => s.kind === "tool").length;
    if (richTools > 0) {
      for (let j = out.length - 1; j >= 0; j--) {
        const ti = out[j].parts.findIndex((p) => p.type === "timeline");
        if (ti < 0) continue;
        if (out[j].nativeRunId) break; // Native activity is reconciled only with its exact Run.
        const absorbed = out[j].parts[ti].steps ?? [];
        if (absorbed.filter((s) => s.kind === "tool").length === richTools) {
          const parts = out[j].parts.slice();
          parts[ti] = { ...parts[ti], steps: rich };
          out[j] = { ...out[j], parts };
        }
        break;
      }
    }
  }
  return out;
}

// One-line plain-text snippet of a group (visible text parts, whitespace collapsed,
// capped). Display + legacy jump-matching only（R152 起引用载荷改用下面的
// groupQuoteText 全文）。Visible answer text ONLY — thinking used to be included
// and (coming first in parts) ate the 200-char cap, so quotes went out as the
// model's English reasoning instead of the message the user meant, derailing
// replies (R151: main "16:24下午茶"/"老板说画" incidents traced to this).
export function groupSnippet(g: Group): string {
  const txt = g.msgs
    .flatMap(m => m.parts.filter(p => p.type === "text").map(p => readableGroupPart(g, p)))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return txt.length > 200 ? `${txt.slice(0, 200)}…` : txt;
}

// 引用的实际载荷：可见正文**全文**（保留换行，段落间空行）。老设计是 200 字快照当
// 「指针」——赌被引用的原文还在模型上下文里；会话被 gateway reset/压缩后指针悬空，
// 模型看不到原文只能瞎接（R152，Maya topic-3 事故）。全文随消息发出后与模型上下文
// 无关，reset 免疫。上限仅防病态长文（正常回复远够不到）。R154 拆出 parts 级实现：
// 右键引用按落点气泡/消息取文（连续同角色消息会归组，整组取文会把相邻消息串进引用）。
export function readableGroupPart(group: Group, part: Part): string {
  const raw = part.text || "";
  return group.role === "user" ? readableAnnotationText(raw, group.annotations.sent.get(part) ?? null)
    : readableAnnotationReply(raw, group.annotations.replies.get(part));
}
export function quoteTextOfParts(parts: Part[], group: Group): string {
  const txt = parts
    .filter((p) => p.type === "text")
    .map(p => readableGroupPart(group, p).trim())
    .filter(Boolean)
    .join("\n\n")
    .trim();
  return txt.length > 20000 ? `${txt.slice(0, 20000)}…` : txt;
}
export function messageExcerptSource(scope: string | null | undefined, message: ChatMsg, part: Part, index: number): ExcerptSource | undefined {
  if (!scope || message.local || !["user", "assistant"].includes(message.role)) return;
  // Reports posted back to this thread contain Pages published in a different session.
  const partEvent = message.backgroundReport ? undefined : part.sourceEventId;
  const canonical = partEvent ?? message.canonicalSourceEventId;
  const eventId = canonical ?? message.id ?? message.actionId;
  if (eventId) return { scope, eventId, part: partEvent ? 0 : index, background: !!canonical && !message.pending };
}


export function groupQuoteText(g: Group): string {
  return quoteTextOfParts(g.msgs.flatMap((m) => m.parts), g);
}

// A footer follows the group's last text bubble, even after a multipart reply.
export function lastQuoteableBubble(g: Group): [messageIndex: number, partIndex: number] | undefined {
  for (let messageIndex = g.msgs.length - 1; messageIndex >= 0; messageIndex--) {
    const parts = g.msgs[messageIndex].parts;
    for (let partIndex = parts.length - 1; partIndex >= 0; partIndex--) {
      const part = parts[partIndex];
      if (part.type === "text" && part.text?.trim()) return [messageIndex, partIndex];
    }
  }
}

export function chatErrorPresentation(message: ChatMsg, raw: string, t: TFn) {
  let translated = raw ? translateGatewayError(raw, t) : "";
  if (translated && isBareErrorCode(translated)) {
    translated = t(message.errPrefix === "chat.sendFailed" ? "chat.gwErrors.requestFailedCode" : "chat.gwErrors.taskFailedCode",
      { code: translated });
  }
  return {
    text: message.errPrefix ? t(message.errPrefix, { msg: translated || t("chat.unknown") }) : translated,
    original: raw && raw !== translated ? raw : undefined,
  };
}

// Keep authored Markdown, and copy system errors in the language shown in Chat.
export function groupCopyText(g: Group, t: TFn, msgIndex?: number, partIndex?: number): string {
  const message = msgIndex != null ? g.msgs[msgIndex] : undefined;
  const part = message && partIndex != null ? message.parts[partIndex] : undefined;
  return (message ? [message] : g.msgs).flatMap(m => (part ? [part] : m.parts).map(p => {
    if (p.type === "text" && !m.pending && !m.local && (m.role === "system" || isErrorTurn(m))) {
      return chatErrorPresentation(m, p.text ?? "", t).text;
    }
    return readableGroupPart(g, p);
  })).join("\n").trim();
}

export type MessageAttachment = ChatClipboardAttachment & { original?: ChatAttachment; continuationReference?: ContinuationReference };

export function copyChatMessage(text: string, media: MessageAttachment[], current: () => boolean, t: TFn,
  setToast: Dispatch<SetStateAction<ChatToastNotice | null>>) {
  const show = (ok: boolean) => {
    if (!current()) return;
    const notice: ChatToastNotice = { text: t(ok ? "chat.copied" : "chat.copyFailed"), kind: ok ? "success" : "error" };
    setToast(notice);
    setTimeout(() => setToast(value => value === notice ? null : value), ok ? 1200 : 2600);
  };
  void writeChatClipboard(text, media, current).then(copied => { if (copied) show(true); }, () => show(false));
}

export type ChatMessageMenuTarget = { x: number; y: number } & ({ selectedText: string } | {
  group: Group; copyText: string; media: MessageAttachment[];
  attachmentTarget?: MessageAttachment; msgIndex?: number; partIndex?: number;
});

export function chatMessageMenuTarget(event: ReactMouseEvent, group: Group, t: TFn, text?: string, attachment?: MessageAttachment,
  segmentMedia?: MessageAttachment[]): ChatMessageMenuTarget {
  event.preventDefault();
  if (attachment) event.stopPropagation();
  const position = { x: event.clientX, y: event.clientY };
  const selectedText = attachment ? null : chatSelectionAt(event.target, position.x, position.y);
  if (selectedText !== null) return { ...position, selectedText };

  // Target the clicked bubble even when several messages render in the same group.
  const target = event.target instanceof Element ? event.target : null;
  const messageIndex = target?.closest("[data-mi]")?.getAttribute("data-mi");
  const quotePart = target?.closest("[data-qp]")?.getAttribute("data-qp");
  const msgIndex = messageIndex == null ? undefined : Number(messageIndex);
  const partIndex = quotePart == null ? undefined : Number(quotePart);
  const message = msgIndex === undefined ? undefined : group.msgs[msgIndex];
  return { ...position, group, attachmentTarget: attachment, msgIndex, partIndex,
    copyText: attachment ? "" : text ?? groupCopyText(group, t, msgIndex, partIndex),
    media: attachment ? [attachment] : partIndex === undefined ? segmentMedia ?? (message ? [message] : group.msgs).flatMap(messageMedia) : [] };
}

export function groupQuotePayload(g: Group, msgIndex?: number, partIndex?: number, attachmentTarget?: MessageAttachment) {
  const message = msgIndex == null ? undefined : g.msgs[msgIndex];
  const part = message && partIndex != null ? message.parts[partIndex] : undefined;
  const text = attachmentTarget ? "" : (part?.type === "text" ? quoteTextOfParts([part], g) : "")
    || (message ? quoteTextOfParts(message.parts, g) : "") || groupQuoteText(g);
  const media = attachmentTarget ? [attachmentTarget] : text ? [] : (message ? [message] : g.msgs).flatMap(messageMedia);
  return { text, media };
}

export function continuationMessageReference(message: ChatMsg | undefined, partIndex?: number): ContinuationReference | undefined {
  if (!message?.continuationSource || message.pending || message.continuationSource.hasAttachments
    || (message.role !== "user" && message.role !== "assistant")) return;
  const parts = partIndex === undefined ? message.parts : [message.parts[partIndex]];
  if (!parts.some(part => part?.type === "text" && part.text?.trim())) return;
  return { kind: message.role === "user" ? "user_message" : "assistant_message", eventId: message.continuationSource.eventId };
}

export function messageImage(message: ChatMsg, preview: string, index: number): MessageAttachment {
  const item = (message.nativeAttachments ?? message.retryAttachments)?.filter(item => !item.kind || item.kind === "image")[index];
  const original = item && (item.dataUrl === preview || item.dataUrl.startsWith("/") && `${item.dataUrl}&preview=1` === preview) ? item : undefined;
  const extension = /^data:image\/([a-z0-9]+)[;,]/i.exec(preview)?.[1] ?? "png";
  return { kind: "image", name: original?.name ?? `image.${extension}`, src: original?.dataUrl ?? preview, preview, original };
}

export function messageFile(message: ChatMsg, file: ChatFile): MessageAttachment {
  const original = file.src ? (message.nativeAttachments ?? message.retryAttachments)?.find(item =>
    item.dataUrl === file.src && item.name === file.name) : undefined;
  const ref = file.nativeRef;
  // The Server checks the saved bytes and authority when the reference is used.
  const continuationReference = message.role === "user" && !message.pending && message.continuationSource?.hasAttachments
    && ref && ref.size <= 24 * 1024 && (ref.mimeType.startsWith("text/") || ["application/json", "application/xml"].includes(ref.mimeType))
    ? { kind: "attachment" as const, eventId: message.continuationSource.eventId, attachmentId: ref.id } : undefined;
  return { kind: file.kind === "image" ? "image" : "file", name: file.name, src: file.src, path: file.path, original, continuationReference };
}

export function messageMedia(message: ChatMsg): MessageAttachment[] {
  return [...(message.images ?? []).map((src, index) => messageImage(message, src, index)),
    ...(message.files ?? []).map(file => messageFile(message, file))];
}

export const attachmentQuoteText = (media: readonly MessageAttachment[]) => media.map(item => `[${item.name}]`).join(" ");

export function quotedChatAttachment(item: MessageAttachment): ChatAttachment[] {
  if (item.original) return [item.original];
  const dataUrl = item.src;
  const mimeType = dataUrl && /^data:([^;,]+);base64,/i.exec(dataUrl)?.[1];
  if (!dataUrl || !mimeType) return [];
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return [{ id: crypto.randomUUID(), dataUrl, name: item.name, mimeType,
    kind: item.kind === "image" ? "image" : mimeType === "application/pdf" ? "pdf" : "file",
    sizeBytes: Math.floor(base64.length * 3 / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0) }];
}


// ---- ANSI (SGR) → HTML（R1 终端渲染）----
// 工具输出（terminal/execute_code）常带 ANSI 颜色码；纯 <pre> 里是一坨 \u001b[31m
// 乱码。这里做最小 SGR 子集：0 重置 / 1 加粗 / 30-37·90-97 前景色；38/48 扩展色
// 按参数长度整段跳过（不猜色，只保证后续解析不错位）。先整体 HTML 转义再插
// span，杜绝注入。
export const ANSI_PATTERN = /\u001b\[[0-9;]*m/;
export function ansiToHtml(raw: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let html = "";
  let openCount = 0;
  const closeAll = () => {
    while (openCount > 0) {
      html += "</span>";
      openCount -= 1;
    }
  };
  for (const piece of raw.split(/(\u001b\[[0-9;]*m)/)) {
    const m = /^\u001b\[([0-9;]*)m$/.exec(piece);
    if (!m) {
      html += esc(piece);
      continue;
    }
    const codes = (m[1] === "" ? "0" : m[1]).split(";").map((n) => Number(n) || 0);
    for (let i = 0; i < codes.length; i += 1) {
      const c = codes[i];
      if (c === 38 || c === 48) {
        // 扩展色序列：38;5;N（跳 2）或 38;2;R;G;B（跳 4）——不渲染但必须跳对位。
        i += codes[i + 1] === 2 ? 4 : 2;
        continue;
      }
      if (c === 0) closeAll();
      else if (c === 1) {
        html += '<span class="chat-ansi chat-ansi-b">';
        openCount += 1;
      } else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) {
        html += `<span class="chat-ansi chat-ansi-${c}">`;
        openCount += 1;
      }
      // 其余（背景色/下划线/斜体…）忽略——聊天卡片里保持克制。
    }
  }
  closeAll();
  return html;
}


export function hasMediaLinkCandidate(text: string | undefined): text is string {
  return Boolean(text && (text.includes("/managed-files/") || (text.includes("[") && (text.includes("](") || text.includes("]:")))));
}

export function keyThreadGroups(groups: ReturnType<typeof keyedChatGroups<Group>>, htmlPolicy: HtmlArtifactPolicy = "source") {
  return groups.map(group => {
    const messages = keyedChatMessages(group.item.msgs).map(message => {
      const preview = htmlPolicy !== "source" && message.item.role === "assistant" && !message.item.agentGreeting && !message.item.watchDetails?.quotedBody
        && !message.item.local && !isErrorTurn(message.item);
      const parts = keyedChatChildren(message.item, "part", message.item.parts).map(part => ({ ...part,
        htmlAttachment: preview ? part.item.htmlAttachment : undefined,
        htmlLayout: preview && part.item.type === "text" && part.item.text ? separateChatHtmlCards(part.item.text) : null,
        annotations: group.item.annotations.sent.get(part.item),
        replyNotes: group.item.annotations.replies.get(part.item) }));
      // Put a task on the last reply paragraph, even when files or tool results follow.
      const anchor = trackingAnchor(message.item);
      const trackingPart = anchor ? parts.filter(p => p.item.type === "text" && (p.htmlLayout?.prose ?? p.item.text)?.trim()
        && !p.annotations && !p.item.segmentId?.endsWith(":terminal-error")).at(-1)?.item : undefined;
      return {
        ...message,
        anchor, trackingPart,
        images: message.item.images?.length ? keyedChatChildren(message.item, "image", message.item.images) : [],
        files: message.item.files?.length ? keyedChatChildren(message.item, "file", message.item.files) : [],
        parts,
        publishedFileParts: message.item.role === "assistant" && !message.item.agentGreeting && !message.item.pending && !message.item.local
          && !message.item.isError && message.item.stopReason !== "error"
          ? message.item.parts.flatMap(part => {
            const text = message.item.watchDetails?.quotedBody?.intro ?? part.text;
            return part.type === "text" && hasMediaLinkCandidate(text) ? [text] : [];
          }) : [],
      };
    });
    return { ...group, messages };
  });
}

