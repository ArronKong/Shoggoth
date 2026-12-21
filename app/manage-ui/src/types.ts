// Mirrors the UnifiedCronJob shape produced by the Node backends
// (see app/core/hermes-backend.js normalizeHermesCronJob).

import type telemetryCatalog from "../../core/data/product-telemetry-catalog.json";

export type TelemetryFeature = keyof typeof telemetryCatalog.features;
export type TelemetryStep = "configuration_started" | "connection_verified";
export type TelemetryOutcome = "success" | "error" | "canceled";
export type TelemetryDimension =
  | "backend"
  | "runtime"
  | "provider"
  | "model"
  | "connector"
  | "skill"
  | "agent";
export interface TelemetryUsage {
  runtimeType: string;
  providerId: string;
  modelId: string;
}
export interface TelemetrySettings {
  available: boolean;
  collectionAvailable: boolean;
  disabledReason: "environment" | "ci" | "build" | null;
  enabled: boolean;
  detailedEnabled: boolean;
  basicEpoch: string | null;
  detailedEpoch: string | null;
}
export type TelemetrySettingError =
  | "unavailable"
  | "not_saved"
  | "paused_not_saved"
  | "cleanup_pending";
export interface TelemetrySettingResult {
  error: TelemetrySettingError | null;
  settings: TelemetrySettings;
}

export type TelemetryPayload =
  | { kind: "activity"; payload: Record<string, never> }
  | { kind: "completed_background_task_opened"; payload: Record<string, never> }
  | { kind: "page_used"; payload: { page: string } }
  | {
      kind: "feature_start";
      payload: { feature: TelemetryFeature; operationId: string; backendType: string };
    }
  | {
      kind: "feature_end";
      payload: {
        operationId: string;
        outcome: TelemetryOutcome;
        errorKind: string | null;
        usage: TelemetryUsage | null;
      };
    }
  | {
      kind: "configuration_snapshot";
      payload: { dimension: TelemetryDimension; values: Record<string, number | true | string[]> };
    }
  | { kind: "onboarding_step"; payload: { step: TelemetryStep } };
export type TelemetrySignal = TelemetryPayload & { collectionEpoch: string };

export type StorageGroup =
  | "workspaces"
  | "background"
  | "integration"
  | "agents"
  | "programs"
  | "accounts"
  | "other";
export interface DesktopStorageUsage {
  total: number;
  groups: Record<StorageGroup, number>;
  lastCheck: { at: number; pending: boolean } | null;
}
export interface DesktopStorageBridge {
  read: () => Promise<DesktopStorageUsage | null>;
  open: (kind: "workspaces" | "background") => Promise<boolean>;
}

export interface DesktopProductTelemetryBridge {
  record: (signal: TelemetrySignal) => void;
  getSettings: () => Promise<TelemetrySettings | null>;
  setEnabled: (enabled: boolean) => Promise<TelemetrySettingResult | null>;
  saveDiagnosticFile: () => Promise<"saved" | "canceled" | "failed">;
}

// The backends pass OpenClaw's CronSchedule through as a superset, so a few
// optional fields (tz/staggerMs/anchorMs) ride along beyond the base union.
export type CronSchedule =
  | { kind: "cron"; expr: string; tz?: string; staggerMs?: number }
  | { kind: "rrule"; rrule: string; tz?: string; anchorMs?: number }
  | { kind: "every"; everyMs: number; anchorMs?: number }
  | { kind: "at"; at: string | null }
  | { kind: "on-exit"; command: string; cwd?: string }
  | {
      kind: "stream";
      command: string[];
      cwd?: string;
      mode?: "line" | "match";
      match?: string;
      batchMs?: number;
      maxBatchBytes?: number;
    };

// Backend ids are registry-owned. Keep well-known ids out of this type so a
// newly installed backend does not require a manage-ui release just to appear.
export type CronBackendId = string;

export type OpenClawCronSessionTarget = "main" | "isolated" | "current" | `session:${string}`;
export type OpenClawCronWakeMode = "next-heartbeat" | "now";

export type OpenClawCronPayload =
  | { kind: "systemEvent"; text: string }
  | { kind: "command"; argv: string[] }
  | {
      kind: "agentTurn";
      message: string;
      model?: string | null;
      fallbacks?: string[];
      thinking?: string;
      timeoutSeconds?: number;
      allowUnsafeExternalContent?: boolean;
      externalContentSource?: string;
      lightContext?: boolean;
      toolsAllow?: string[];
    };

export interface OpenClawCronDelivery {
  mode: "none" | "announce" | "webhook";
  channel?: string;
  to?: string;
  threadId?: string;
  accountId?: string;
  bestEffort?: boolean;
  completionDestination?: Record<string, unknown>;
  failureDestination?: Record<string, unknown>;
}

export interface OpenClawCronFailureAlert {
  after?: number;
  channel?: string;
  to?: string;
  cooldownMs?: number;
  includeSkipped?: boolean;
  mode?: "announce" | "webhook";
  accountId?: string;
}

export interface HermesCronRepeat {
  times?: number | null;
  completed?: number;
}

export interface CronBackendDetails {
  capabilityTags?: string[];
  deliveryStatus?: string;
  profile?: string;
  hermesHome?: string;
  raw?: Record<string, unknown>;
}

export type FollowUpState =
  | "setup"
  | "waiting"
  | "checking"
  | "processing"
  | "awaiting_user"
  | "executing"
  | "needs_attention"
  | "paused"
  | "completed"
  | "canceled"
  | "failed";

export type TrackingScheduleTime =
  | { at: number; timeZone?: string }
  | { localTime: string; timeZone: string };
export type TrackingScheduleChange = { before: TrackingScheduleTime; after: TrackingScheduleTime };

export interface WatchExecution {
  state:
    | "queued"
    | "running"
    | "waiting_approval"
    | "waiting_input"
    | "delivered"
    | "partial"
    | "silent"
    | "uncertain"
    | "failed"
    | "canceled";
  triggeredAt?: number;
  model?: string;
  usage?: { inputTokens: number | null; outputTokens: number | null };
  delivered?: string[];
  pending?: string[];
  reason?: string;
  noticeId?: string;
}

export interface TrackingSummary {
  action?: string;
  assignment?: { text: string; messageId?: string; updates?: string[] };
  lastRun?: WatchExecution;
  filePreview?: string;
  modelSelection?: NativeCronModelSelection | null;
  modelBindingIds?: string[];
  group: "attention" | "active" | "paused" | "history";
  actions: string[];
  trigger?: {
    op: string;
    intervalMs: number | null;
    confirmation: number;
    target?: number;
    currency?: string;
    provider?: "agently-mail";
  };
  condition?: {
    op: string;
    value?: string | number;
    unit?: string;
    confirmation?: number;
    fromAt?: number;
    localTime?: string;
    timeZone?: string;
    durationMs?: number;
  };
  access?: "bound" | "required" | "closed";
  changes?: string[];
  scheduleChange?: TrackingScheduleChange;
  dailyDigest?: { at: string; timeZone: string };
  diagnosticLog?: { path: string };
  additionalPage?: { url: string; elementId: string };
  anchorRunId?: string;
  updated?: boolean;
  instruction?: string;
  timeline?: Array<{
    at: number;
    kind: string;
    summary?: string;
    scheduleChange?: TrackingScheduleChange;
  }>;
  usage?: {
    checks: number;
    modelCalls: number;
    tokens: number | null;
    timing?: { onlineMs: number | null; recoveryMs: number | null; userWaitMs: number | null };
  };
}

interface FollowUpBase {
  tracking?: TrackingSummary;
  id: string;
  revision: number;
  agentId: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  nextCheckAt: number | null;
  lastVerifiedAt: number | null;
  reason: string | null;
  sessionKey: string;
}

export interface MailFollowUp extends FollowUpBase {
  kind?: never;
  noticeId?: string;
  state: FollowUpState;
  deadlineAt: number;
  timeZone: string;
  onReply: "close_quietly" | "notify" | "analyze";
  ifNoReply: "remind" | "draft" | "draft_for_approval";
}

export interface SequenceFollowUp extends FollowUpBase {
  kind: "sequence";
  state: "waiting" | "paused" | "needs_attention" | "completed" | "canceled" | "failed";
  deadlineAt: number;
  timeZone: string;
  stepsDone: number;
  stepsTotal: number;
  nextStep: "event" | "time" | null;
}

export interface SequenceFollowUpDetail extends SequenceFollowUp {
  sequence: {
    steps: Array<
      | { kind: "event"; watchId: string; name: string; completedAt: number | null }
      | { kind: "time"; at: number; completedAt: number | null }
    >;
    wakes: number;
    maxWakes: number;
  };
}

interface ReadOnlyFollowUp extends FollowUpBase {
  retryEventId?: string;
  state: "waiting" | "paused" | "needs_attention" | "processing" | "completed";
  deadlineAt: number | null;
}

export interface OrdinaryWatch extends ReadOnlyFollowUp {
  kind: "watch";
  sourceKind:
    | "gmail"
    | "public_json"
    | "public_html"
    | "product_offer"
    | "feed"
    | "directory"
    | "log_file"
    | "heartbeat_file"
    | "composio_trigger"
    | "connector_event"
    | "github_activity";
}

export interface OrdinaryWatchDetail extends OrdinaryWatch {
  canResume: boolean;
  intervalMs: number | null;
  stopAfterDelivery: boolean;
}

export interface ProductFollowUp extends ReadOnlyFollowUp {
  kind: "product_offer";
}

export interface InvestigationFollowUp extends ReadOnlyFollowUp {
  kind: "github_pr" | "workspace_file";
}

export interface InvestigationFollowUpDetail extends InvestigationFollowUp {
  intervalMs: number | null;
  canResume: boolean;
  investigation: {
    resource: string;
    mode: "review" | "extract" | "diagnose";
    requiredChecks: string[];
    version: string | null;
    wakes: number;
    calls: number;
    reviews: number;
    maxWakes: number;
    maxCalls: number;
    maxReviews: number;
  };
}

export interface ProductOfferDetail extends ProductFollowUp {
  intervalMs: number | null;
  canResume: boolean;
  offer: {
    sku: string;
    seller: string;
    condition: "NewCondition" | "UsedCondition" | "RefurbishedCondition";
    priceBasis: "regular" | "coupon" | "member" | "trade_in";
    eligibility: string | null;
    currency: string;
    shippingCountry: string | null;
    op: "lt" | "lte";
    target: number;
    history: {
      count: number;
      firstAt: number | null;
      lastAt: number | null;
      minAmount: number | null;
      maxAmount: number | null;
      lastAmount: number | null;
      points?: { observedAt: number; amount: number }[];
    };
  };
}

export type FollowUpItem =
  | MailFollowUp
  | SequenceFollowUp
  | ProductFollowUp
  | InvestigationFollowUp
  | OrdinaryWatch;
export type FollowUpDetail =
  | MailFollowUpDetail
  | SequenceFollowUpDetail
  | ProductOfferDetail
  | InvestigationFollowUpDetail
  | OrdinaryWatchDetail;

export type FollowUpChange =
  | { action: "set_model"; modelSelection: NativeCronModelSelection | null }
  | { action: "watch_retry"; eventId: string }
  | { action: "watch_pause" | "watch_resume" | "watch_cancel" | "watch_recheck" }
  | { action: "watch_edit"; name: string; intervalMs: number | null; targetAmount?: number }
  | { action: "pause" | "resume" | "retry" | "cancel" | "check_now" }
  | { action: "defer"; checkAt: number; timeZone: string }
  | { action: "edit"; body: string }
  | { action: "reschedule"; deadlineAt: number; timeZone: string };

export interface MailFollowUpDetail extends MailFollowUp {
  progress?: {
    checks: number;
    analyses: number;
    drafts: number;
    notices: number;
    lastNoticeAt: number | null;
    modelCallsToday: number;
    modelLimit: number;
  };
  sendReview?: { actionId: string; expiresAt: number; threadId: string; messageId: string };
  canReconcile?: true;
  draft?: {
    version: number;
    body: string;
    recipient: string;
    from: string;
    subject: string;
    digest: string;
  };
}

interface FollowUpDesktopRequest {
  backend: string;
  agentId: string;
  sessionKey: string;
  id: string;
  expectedRevision: number;
  operationId: string;
}

type FollowUpDesktopResult = { ok: true; item: MailFollowUp } | { ok: false; code: string };

export interface GmailReplyPermission {
  account: string;
  revision: string;
  email: string | null;
  expiresAt: number | null;
}
type GmailPermissionResult =
  | { ok: true; accounts: GmailReplyPermission[]; canGrant: boolean }
  | { ok: false; code: string };
export interface FollowUpDesktopBridge {
  sendAccounts?(request: { backend: string; agentId: string }): Promise<GmailPermissionResult>;
  permission?(request: {
    backend: string;
    agentId: string;
    account: string;
    revision: string;
    enable: boolean;
  }): Promise<GmailPermissionResult>;
  confirm(
    request: FollowUpDesktopRequest & { actionId: string; draftVersion: number; digest: string },
  ): Promise<FollowUpDesktopResult>;
  reconcile(request: FollowUpDesktopRequest): Promise<FollowUpDesktopResult>;
}

export interface UnifiedCronJob {
  id: string; // External Codex ids have their own namespace.
  systemManaged?: boolean;
  origin?: "codex-desktop";
  externalTaskId?: string;
  ownerProfileId?: string;
  runtimeAccountId?: string;
  revision?: string;
  reasoningEffort?: string | null;
  promptPreview?: string;
  sourceReason?: string | null;
  runReason?: string | null;
  nextRunSource?: "codex-desktop" | "calculated";
  codex?: {
    kind: "cron" | "heartbeat";
    cwd: string | null;
    cwds: string[];
    target: { type?: string } | null;
    executionEnvironment: string | null;
    targetThreadId: string | null;
    modelEditable: boolean;
    scheduler: "codex-desktop";
  };
  backendId: CronBackendId;
  agentId?: string;
  name: string;
  description?: string;
  prompt?: string;
  schedule: CronSchedule;
  scheduleDisplay?: string;
  enabled: boolean;
  state?: string;
  stateLabel?: string;
  connectorMigrationRequired?: boolean;
  actions?: {
    edit?: boolean;
    toggle?: boolean;
    delete?: boolean;
    run?: boolean;
    reason?: "system-managed";
  };
  createdAt?: number | null; // epoch ms; calendar hides occurrences before this
  lastRunAt?: number | null;
  lastStatus?: string;
  outputDisposition?: "pending" | "deliver" | "silent";
  lastError?: string;
  nextRunAt?: number | null;
  model?: string;
  modelSelection?: NativeCronModelSelection | null;
  provider?: string;
  baseUrl?: string;
  deliver?: string;
  deliveryTarget?: "group";
  watch?: boolean;
  deleteAfterRun?: boolean;
  sessionTarget?: OpenClawCronSessionTarget;
  wakeMode?: OpenClawCronWakeMode;
  payload?: OpenClawCronPayload | { kind: "heartbeat" | "skillCollectionReview" };
  delivery?: OpenClawCronDelivery;
  failureAlert?: OpenClawCronFailureAlert | null;
  script?: string;
  noAgent?: boolean;
  repeat?: HermesCronRepeat;
  skills?: string[];
  contextFrom?: string[];
  enabledToolsets?: string[];
  workdir?: string;
  profile?: string;
  backendDetails?: CronBackendDetails;
  rawCapabilities?: string[];
}

export type CronRunStatus = "ok" | "error" | "skipped";
export type CronCompletionStatus = "succeeded" | "failed" | "unknown";
export type CronDeliveryStatus = "delivered" | "not-delivered" | "unknown" | "not-requested";
export type CronErrorReason =
  | "auth"
  | "auth_permanent"
  | "format"
  | "rate_limit"
  | "overloaded"
  | "billing"
  | "server_error"
  | "timeout"
  | "tls_certificate"
  | "context_overflow"
  | "model_not_found"
  | "session_expired"
  | "empty_response"
  | "no_error_details"
  | "unclassified"
  | "unknown";

export interface CronFailureNotificationDelivery {
  delivered?: boolean;
  status: CronDeliveryStatus;
  error?: string;
}

// One historical run of a cron job (see backend getCronRuns()).
export interface CronScheduleRecovery {
  reason: "catch-up" | "missed" | "expired";
  scheduledAt: number;
  decidedAt: number;
  startedAt: number | null;
  coalescedCount: number;
  countCapped: boolean;
}

export interface CronRun {
  deliveryTarget?: "group";
  groupChat?: CronGroupChat;
  outputDisposition?: "pending" | "deliver" | "silent";
  executionOrigin?: "codex-desktop" | "shoggoth";
  executionStatus?: string;
  reviewStatus?: string;
  reasoningEffort?: string | null;
  workspace?: string | null;
  taskRevision?: string;
  nameAtRun?: string;
  scheduleRecovery?: CronScheduleRecovery;
  startedAt?: number | null;
  finishedAt?: number | null;
  status?: CronRunStatus | string;
  completionStatus?: CronCompletionStatus;
  error?: string;
  errorReason?: CronErrorReason;
  summary?: string;
  durationMs?: number;
  sessionKey?: string;
  runId?: string;
  nextRunAt?: number | null;
  deliveryStatus?: CronDeliveryStatus | string;
  deliveryError?: string;
  deliverySuppressionReason?: string;
  failureNotificationDelivery?: CronFailureNotificationDelivery;
  diagnostics?: unknown;
  model?: string;
  provider?: string;
}

// Latest delivered content for a cron job (see backend getCronLatestDelivery()).
// `source` says where `fullText` came from: "group" = published message,
// "transcript" = full run/session output, "summary" = bounded preview,
// "none" = no output recoverable (e.g. a never-run / errored job or an old backend).
// R342:cron 单次运行的 Agent Trajectory（过程 parts，来自 run/session 转录）。
// 后端不支持或转录不可用时 supported=false，UI 隐藏该区。
export interface CronTrajectoryPart {
  type: "thinking" | "toolCall" | "toolResult" | "text";
  text?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolCallId?: string;
  isError?: boolean;
  ts?: number;
}
export interface CronRunTrajectory {
  supported: boolean;
  reason?: string;
  parts: CronTrajectoryPart[];
}

export interface CronGroupChat {
  groupId: string;
  ownerScope: string;
}

export interface CronDelivery {
  scheduleRecovery?: CronScheduleRecovery;
  deliveryTarget?: "group";
  groupChat?: CronGroupChat;
  outputDisposition?: "pending" | "deliver" | "silent";
  deliverySuppressionReason?: string;
  runId?: string;
  status?: string;
  startedAt?: number | null;
  finishedAt?: number | null;
  model?: string;
  provider?: string;
  durationMs?: number;
  summary?: string;
  fullText?: string | null;
  source?: "group" | "transcript" | "summary" | "none";
  sessionKey?: string;
  error?: string;
  deliveryStatus?: string;
}

interface CronJobInputBase {
  backendId: CronBackendId;
  agentId?: string;
  name?: string;
  description?: string;
  prompt?: string;
  model?: string;
  provider?: string;
  baseUrl?: string;
  enabled?: boolean;
  deliver?: string;
  schedule: CronSchedule;
}

// OpenClaw 的创建/编辑输入保留完整 gateway cron 控制面。
export interface OpenClawCronJobInput extends CronJobInputBase {
  backendId: "openclaw";
  deleteAfterRun?: boolean;
  sessionTarget?: OpenClawCronSessionTarget;
  wakeMode?: OpenClawCronWakeMode;
  payload?: OpenClawCronPayload;
  delivery?: OpenClawCronDelivery;
  failureAlert?: OpenClawCronFailureAlert | null;
}

// Hermes 的创建/编辑输入保留自动化任务特有能力。
export interface HermesCronJobInput extends CronJobInputBase {
  backendId: "hermes";
  repeat?: number | HermesCronRepeat | null;
  skills?: string[];
  script?: string;
  noAgent?: boolean;
  contextFrom?: string[];
  enabledToolsets?: string[];
  workdir?: string;
  profile?: string;
}

export interface NativeCronModelSelection {
  bindingId: string;
  model: string;
  modelProviderRef?: string;
}

export type CronModelChoice = NativeCronModelSelection | { model: string; provider?: string };

export interface CronModels {
  models: Array<
    | SessionRuntimeModel
    | (Omit<
        Pick<
          UnifiedModel,
          "id" | "name" | "provider" | "providerName" | "reasoning" | "pricing" | "available"
        >,
        "provider"
      > & { provider: string | null })
  >;
  runtimes?: SessionRuntimeModels["runtimes"];
  defaultSelection?: CronModelChoice;
}

export interface NativeCronJobInput extends CronJobInputBase {
  backendId: string;
  modelSelection?: NativeCronModelSelection | null;
  workspace?: string | null;
  misfirePolicy?: "skip" | "latest" | "all-bounded";
  maxCatchUp?: number;
  overlapPolicy?: "skip" | "queue";
  threadPolicy?: "new" | "continue";
  threadId?: string | null;
}

/** @deprecated Use NativeCronJobInput; retained for source compatibility. */
export type ShoggothCronJobInput = NativeCronJobInput;

export interface CodexCronJobInput extends Omit<CronJobInputBase, "model"> {
  operationId?: string;
  origin: "codex-desktop";
  kind: "cron" | "heartbeat";
  model?: string | null;
  reasoningEffort?: string | null;
  cwd?: string;
  executionEnvironment?: "local" | "worktree";
  targetThreadId?: string;
  revision?: string;
}
export interface CodexAutomationSource {
  available: boolean;
  canCreate: boolean;
  reason?: string | null;
  /** Null while no AI assistant runs on the local Codex CLI by default. */
  origin: "codex-desktop";
  ownerAgentId: string | null;
  ownerProfileId: string | null;
  backendId: string;
  timeZone: string;
  unavailable: Array<{ id: string; reason: string }>;
}
export interface CodexAutomationModel {
  id: string;
  name: string;
  isDefault: boolean;
  thinkingOptions: string[];
  thinkingDefault: string | null;
}
export interface CodexAutomationRunResult extends CronRun {
  available: boolean;
  outputComplete: boolean;
  outputSource: string | null;
  fullText: string | null;
  contentRevision: string;
  contentLength: number;
  interaction?: { type: "approval" | "prompt"; payload: InteractiveRequestV1 };
}
export type CronJobInput =
  | OpenClawCronJobInput
  | HermesCronJobInput
  | NativeCronJobInput
  | CodexCronJobInput;

// One model from a backend's catalog (see backend getModels()).
export interface UnifiedModel {
  id: string;
  name: string;
  provider: string;
  /** Display name from the configured endpoint; never used as a routing id. */
  providerName?: string;
  backendId: string; // "openclaw" | "hermes"
  available?: boolean;
  unavailableReason?: string;
  unavailableUntil?: number;
  contextWindow?: number;
  reasoning?: boolean;
  thinkingOptions?: string[];
  thinkingDefault?: string | null;
  // Fast-mode capability (service-tier request param; Hermes /api/model/options
  // capabilities.fast). Gates the chat page's ⚡ toggle; undefined = unknown.
  fast?: boolean;
  // Per-model pricing as pre-formatted $/Mtok strings ("$3.00" | "free" | "").
  // Hermes-only (from /api/model/options); OpenClaw provides none.
  pricing?: { input?: string; output?: string; cache?: string | null; free?: boolean };
  // Hermes-only: provider ref the chat `/model` command must use when it differs
  // from `provider` — user-defined (config.yaml) providers need `custom:<name>`
  // (Hermes only parses built-in provider names before the colon).
  acpProviderRef?: string;
  // Shared-backend profile ids that independently advertised this model.
  // The chat surface intersects this with ChatCapabilities.modelScope.
  modelScopes?: string[];
  // Profiles for which this is the runtime-advertised inherited default.
  // Kept separate from modelScopes because defaults can differ per Agent.
  defaultModelScopes?: string[];
}

export interface AgentModelCatalog {
  models: UnifiedModel[];
  defaultModel: string | null;
}

// 聊天面能力（GET /__api/chat/capabilities?agent=）：composer 按此渲染附件
// accept 列表与大小预检。image 是兼容底线；pdf/file 由真实可传输的后端声明。
export interface ChatCapabilities {
  observeAfterSend?: boolean;
  prewarm?: boolean;
  runtimeFeatures?: RuntimeFeatures;
  /** Cards and reports for background tasks dispatched from this chat. */
  backgroundTasks?: boolean;
  backgroundChat?: boolean;
  attachments: {
    image?: { maxBytes?: number };
    pdf?: { maxBytes?: number; maxPages?: number };
    file?: { maxBytes?: number; maxAudioBytes?: number };
  };
  // Negotiated limit for the complete gateway request JSON frame, including
  // UTF-8 text, base64 expansion, attachment metadata, and the RPC envelope.
  maxPayloadBytes?: number;
  // Native uploads use separate chunks; this is the JSON-encoded text budget.
  maxPromptBytes?: number;
  maxAttachmentBytes?: number;
  maxAttachments?: number;
  // This transport consumes the sanitized gateway.ready policy. It is a
  // capability marker, not a concrete backend identity check.
  gatewayPolicy?: boolean;
  // 未被本地处理的 / 命令交给 execSlash 服务端执行（而不是当聊天消息发出）。
  slash?: boolean;
  // Runtime 能把新文本追加到当前正在执行的 turn，而不是等结束后新开一轮。
  steer?: boolean;
  // 共享 backend 下按 Agent 固定的 provider/runtime 目录边界。声明后模型菜单只展示
  // 该 provider 的条目，避免相同 model id 或其它 CLI 的模型跨 Agent 误选。
  modelProvider?: string;
  // Isolated Agent Profile boundary inside a shared backend/provider catalog.
  modelScope?: string;
  permissions?: {
    scope: "session" | "profile";
    apply: "next-turn" | "live";
    defaultMode?: string;
    options: ChatPermissionModeOption[];
  };
  // 后端未就绪的降级信号（Hermes dashboard 冷启动竞态）：这份能力是**临时**的
  // image-only，UI 不得当终态缓存，须重取，否则命令/附件会永久停在退化态。
  notReady?: boolean;
}

export type ChatSecretDisclosure = { id: string; recipient: "OpenAI"; expiresAt: number };
export type LocalSpeechStatus = {
  authorized: boolean;
  onDevice: boolean;
  status: "authorized" | "denied" | "restricted" | "not-determined" | "unavailable";
};

export interface ChatSecretReference {
  reference: string;
  kind: "password" | "api_key" | "token" | "private_key" | "secret";
  expiresAt: number | null;
  available: boolean;
}

export interface ChatSecretResult {
  receiptId: string;
  tool: string;
  status: "dispatching" | "unknown" | "completed";
  at: number;
  expiresAt: number;
  originalAvailable: boolean;
}

export interface ChatPermissionModeOption {
  id: string;
  label: string;
  description?: string;
  risk?: "safe" | "standard" | "elevated" | "danger";
  requiresConfirmation?: boolean;
}

/** Safe browser projection of an OpenClaw 2026.8.1 assistant-message Canvas. */
export interface ChatCanvasWidgetPreview {
  kind: "canvas";
  surface: "assistant_message";
  render: "url";
  viewId: string;
  url: string;
  title?: string;
  preferredHeight?: number;
  boardWidgetName?: string;
}

/** Structured content block stored in chat history and emitted by live/final turns. */
export interface ChatCanvasWidgetPart {
  type: "canvas";
  preview: ChatCanvasWidgetPreview;
  rawText?: string;
}

/** 主进程生成的聊天历史缓存隔离摘要；不包含数据目录、URL 或凭据。 */
export interface ChatCacheScope {
  backendId: string;
  cacheScope: string;
  memoryOnly?: true;
}

/** App-owned read acknowledgements; history remains owned by its backend. */
export interface ChatReadState {
  version: 1;
  installationId: string;
  since: number;
  revision: number;
  read: Record<string, number>;
}

// 服务端斜杠命令目录（GET /__api/chat/slash?agent=）。
export interface SlashCatalogResponse {
  supported: boolean;
  reason?: string | null;
  commands: Array<{
    name: string;
    description: string;
    args?: string | null;
    category?: string;
    aliases?: string[];
    source?: string;
    execution?: "runtime" | "client" | "cli";
    allowWhileRunning?: boolean;
  }>;
}

// 服务端斜杠执行结果（POST /__api/chat/slash/exec）。
export interface SlashExecResult {
  kind: "output" | "send" | "prefill";
  text?: string | null;
  warning?: string | null;
  executionUncertain?: boolean;
}

// 一次经过后端 fresh 校验的目录快照；revision 是内容寻址真值。
export interface ModelCatalogSnapshot {
  backendId: string;
  catalogRevision: string;
  models: UnifiedModel[];
  verifiedAt: number;
  legacyPlaceholder?: boolean;
}

// `/__api/models` 的传输结构；unchanged 响应会有意省略 models。
export interface ModelCatalogWireResponse {
  models?: UnifiedModel[];
  catalogRevision: string;
  unchanged?: boolean;
}

// 后端在首次写入前公开的模型变更能力，用于前端 fail-closed 门控。
export interface ModelChangeCapabilities {
  supported: boolean;
  create: boolean;
  update: boolean;
  rename: boolean;
  delete: boolean;
  updateProvider: boolean;
  renameProvider?: boolean;
  configurationDraft?: boolean;
  mutationSemantics?: "native-config";
  credentialManagement?: boolean;
  deleteCatalogModel?: boolean;
  renameCatalogModel?: boolean;
  batch?: boolean;
  auxiliary?: boolean;
  /** 该后端的模型配置按 agent 各存一份 → 主模型等设置归「代理」页，模型页只留凭证层。
      静态事实，不随运行时探测翻转（见 agent-backend.js 的契约注释）。 */
  perAgentModelSettings?: boolean;
  /** 该后端有「提供方」页签数据面（provider 目录 + OAuth 卡）。静态事实，同上不随
      运行时探测翻转（OpenClaw 恒真）。 */
  providerDirectory?: boolean;
  /** 授权 profile 的读取、替换 Key 和删除是否由此后端支持。静态能力，缺省禁用。 */
  manageAuthProfiles?: boolean;
  /** 模型目录完全来自账号登录与自定义端点，没有可编辑的目录条目。静态能力。 */
  providerManagedCatalog?: boolean;
  fields?: Record<string, boolean>;
  blockers?: string[];
  configWrite?: ModelConfigWriteCapabilities;
}

// config-only 降级写能力：完整立即应用不可用时仍可保存配置，生效由 activation 完成。
export interface ModelConfigWriteCapabilities {
  supported: boolean;
  create: boolean;
  update: boolean;
  delete: boolean;
  updateProvider: boolean;
  configurationDraft?: boolean;
  mutationSemantics?: "native-config";
  // provider 改名(update-provider patch.renameTo);后端能同步迁移引用与凭证才声明
  renameProvider?: boolean;
  // 目录模型删除(config 不管定义,allowlist 移除);后端支持才声明
  deleteCatalogModel?: boolean;
  // 目录模型 id 改名(allowlist 搬键+引用改写);后端支持才声明
  renameCatalogModel?: boolean;
  // 批量合并写(草稿层一次提交);后端支持才声明
  batch?: boolean;
  activation: { kind: string; available?: boolean } | null;
  // 数组 = 全 kind 通用；map = "*" 通用 + 按 kind（create/update/update-provider…）追加。
  bypassBlockerCodes?: string[] | Record<string, string[]>;
  blockers?: string[];
}

// 非终态模型变更的安全公开投影，用于 App 重启后恢复同一幂等操作。
export interface PendingModelChange {
  operationId: string;
  backendId: string;
  providerKey: string;
  kind: string;
  status: ModelChangeApplyResult["status"];
  stage: string;
  source: { provider?: string; modelId?: string } | null;
  target: { provider?: string; modelId?: string } | null;
}

// Main/preload metadata-only model recovery contract. No request or secret data.
export interface ModelOperationRecoveryIdentity {
  version: 1;
  backendId: string;
  providerKey: string;
  operationId: string;
}
export interface ModelOperationRecoveryStoredRow extends ModelOperationRecoveryIdentity {
  status: string;
  code?: "model_recovery_requested";
}
export interface DesktopModelOperationRecoveryBridge {
  read: () => Promise<unknown>;
  retain: (row: ModelOperationRecoveryStoredRow) => Promise<unknown>;
  ack: (identity: ModelOperationRecoveryIdentity) => Promise<unknown>;
}

export interface PendingModelOperationIdentities {
  version: 1;
  backendId: string;
  operations: Array<{
    operationId: string;
    providerKey: string;
    status: "in_progress" | "partial" | "blocked" | "needs_secret" | "cleanup_pending";
    stage: string;
    code?: string;
  }>;
}

// 原操作 journal 的闭合只读投影，不含凭证、请求载荷或恢复能力。
export type ModelChangeOperation = {
  version: 1;
  backendId: string;
  operationId: string;
  providerKey: string;
  stage: string;
  code?: string;
} & (
  | { status: "applied" | "failed" | "compensated"; terminal: true }
  | {
      status:
        | "in_progress"
        | "partial"
        | "blocked"
        | "needs_secret"
        | "cleanup_pending"
        | "not_found";
      terminal: false;
    }
);

// 新增与编辑共用的完整变更输入；凭证只存在于当前请求内。
export interface ModelChangeSpec {
  providerKey: string;
  providerMode: "existing" | "new";
  sourceModelId?: string;
  baseUrl?: string;
  apiKey?: string;
  api?: string;
  model: {
    id: string;
    name?: string;
    contextWindow?: number;
    maxTokens?: number;
    reasoning?: boolean;
    advanced?: Record<string, unknown>;
  };
}

// 保存前的影响预览，包含引用迁移范围与运行态应用方式。
export interface ModelChangePreview {
  previewToken: string;
  capabilities: ModelChangeCapabilities;
  references: Array<{
    store: string;
    profile?: string | null;
    referenceKey: string;
    writable?: boolean;
  }>;
  blockers: Array<{
    code: string;
    store?: string;
    message: string;
    referenceKey?: string;
  }>;
  runtimeApply?: string;
  fingerprints: Record<string, string>;
}

// 模型变更的终态结果；成功时 catalog 可直接发布到共享目录。
export interface ModelChangeApplyResult {
  operationId: string;
  /** Client provenance: the original HTTP ACK carried the exact requested identity. */
  receiptIdentityVerified?: boolean;
  status:
    | "applied"
    | "partial"
    | "failed"
    | "blocked"
    | "needs_secret"
    | "cleanup_pending"
    | "compensated";
  stage: string;
  code?: string;
  /** Server-verified availability of the reference-removal confirmation path. */
  canForce?: boolean;
  catalog?: ModelCatalogSnapshot;
  configSaved?: boolean;
  catalogPending?: boolean;
  retryable?: boolean;
  needsVerification?: boolean;
  // config-only 保存成功时的生效方式（如 gateway_restart）；完整应用无此字段。
  activation?: { kind: string; available?: boolean } | null;
  // 兼容旧 mutation 路由的部分写提示；新协调器使用 status/details。
  warnings?: string[];
  details?: Array<{
    stage: string;
    reference?: string;
    status: string;
    message?: string;
    retryable?: boolean;
  }>;
}

// 授权登录 provider 的凭证 profile 脱敏投影；完整 key/token 永不下发。
export interface ModelAuthProfile {
  id: string;
  provider: string;
  type: string;
  label?: string;
  displayName?: string;
  keyTail?: string;
  email?: string;
  expires?: number;
  // 授权存放层:store=主 auth-profiles.json;agents=仅各 agent sqlite 凭证库
  // (gateway 登录直写,主文件看不到);both=两层都有;canonical=9.1 权威 state store
  source?: "store" | "agents" | "both" | "canonical";
  agentCount?: number;
}

export interface ModelAuthProfilesResponse {
  supported: boolean;
  reason?: string;
  profiles: ModelAuthProfile[];
}

// Auxiliary per-task model assignments (Hermes-only). provider "auto" = use main.
export interface AuxiliaryModels {
  slots: { task: string; provider: string; model: string }[];
  main: { provider?: string; model?: string };
}

// ---- Hermes 模型设置整合面（官方「模型」+「提供方」全量移植，R286）----

// 设置目录里的一个 provider 行（含未配置的：authenticated:false + authType/keyEnv
// 供行内激活/OAuth 引导；官方 /api/model/options?include_unconfigured=1 同款）。
export interface ModelSettingsProvider {
  name: string;
  slug: string;
  models: string[];
  totalModels?: number;
  authenticated?: boolean;
  // "api_key" = 粘贴 keyEnv 行内激活；oauth_* / external 等 = 登录引导
  authType?: string;
  keyEnv?: string;
  isUserDefined?: boolean;
  isCurrent?: boolean;
  warning?: string;
  // Nous 专属：免费档标记 + 免费档不可选的付费模型
  freeTier?: boolean;
  unavailableModels?: string[];
  // 按模型 id 的能力表（fast/reasoning 门控默认参数控件）
  capabilities?: Record<string, { fast?: boolean; reasoning?: boolean }>;
  pricing?: Record<
    string,
    { input?: string; output?: string; cache?: string | null; free?: boolean }
  >;
}

// MoA 模型槽（reference / aggregator 共用）。
export interface MoaSlot {
  provider: string;
  model: string;
  reasoningEffort?: string;
  enabled?: boolean;
}

export interface MoaPreset {
  aggregator: MoaSlot;
  referenceModels: MoaSlot[];
  enabled: boolean;
  aggregatorTemperature?: number;
  referenceTemperature?: number;
  maxTokens?: number;
  referenceMaxTokens?: number | null;
  referenceTimeout?: number | null;
  degradedReferencePolicy?: "loud" | "silent";
  fanout?: string;
  // 未列出的服务端字段原样透传（round-trip 不丢）
  [extra: string]: unknown;
}

export interface MoaConfig {
  defaultPreset: string;
  activePreset: string;
  presets: Record<string, MoaPreset>;
  [extra: string]: unknown;
}

// 切主模型后仍钉在其它 provider 上的辅助槽（官方 stale_aux）。
export interface StaleAuxSlot {
  task: string;
  provider: string;
  model: string;
}

// GET /__api/models/settings 聚合快照。supported:false = 该后端无此设置面（隐藏区块）。
export interface HermesModelSettings {
  supported: boolean;
  profile?: string;
  profiles?: string[];
  main?: { provider: string; model: string };
  providers?: ModelSettingsProvider[];
  auxiliary?: AuxiliaryModels;
  // 原始配置值：reasoningEffort ""=medium、false/disabled=关；serviceTier fast/priority/on=快速档
  defaults?: { reasoningEffort: string; serviceTier: string };
  fallbacks?: { provider: string; model: string }[];
  moa?: MoaConfig | null;
}

// 自定义端点（OpenAI 兼容自建端点；官方 custom-endpoints 同款字段）。
export interface CustomEndpoint {
  advanced?: Record<string, unknown>;
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  models: string[];
  /** 主模型绑定的只读用途信息，不含凭据或原始配置。 */
  primaryModelUsage?: Array<{ modelId: string; isDefault: boolean; agentIds: string[] }>;
  api?: string | null;
  hasApiKey: boolean;
  /** Provider-wide state is incomplete; never present this as an absent Key. */
  apiKeyStatusUnknown?: boolean;
  apiKeyPreview?: string | null;
  canRevealApiKey?: boolean;
  canClearApiKey?: boolean;
  contextLength?: number | null;
  discoverModels: boolean;
  isCurrent?: boolean;
  /** 该端点存在于哪些 profile（聚合读才有；少于全部 = 历史漂移）。 */
  profiles?: string[];
  /** 在哪些 profile 里是当前主模型（激活是 per-profile 的，不广播）。 */
  activeIn?: string[];
  // "direct-config" = config.yaml 直管条目（只读，不可删）
  source?: string;
}

export interface CustomEndpointsSnapshot {
  supported: boolean;
  id?: string;
  current?: { provider: string; model: string; baseUrl: string };
  /** 聚合读覆盖到的 profile 全集（用于判断某条端点是否缺 profile）。 */
  profiles?: string[];
  endpoints: CustomEndpoint[];
  /** 广播写时部分 profile 失败的说明（全失败会直接抛错）。 */
  warnings?: string[];
  form?: {
    apiOptions?: string[];
    defaultApi?: string;
    nameEditable?: boolean;
    /** The endpoint name is the provider ID, with no separate display name. */
    nameIsProviderId?: boolean;
    /** Existing provider IDs can be renamed with their references. */
    providerIdEditable?: boolean;
    firstModelIsDefault?: boolean;
    /** Model selection can be saved atomically with reference confirmation. */
    batchModelSelection?: boolean;
    /** Add each model through its own managed transaction and original operation. */
    singleModelMutations?: boolean;
    /** Confirmed deselection may retain existing Agent primary bindings. */
    allowPrimaryModelRemoval?: boolean;
    configurationDraft?: boolean;
    canEditApiKey?: boolean;
    configRevision?: string;
    allowEmptyModels?: boolean;
  };
}

export interface CustomEndpointInput {
  advanced?: Record<string, unknown>;
  id?: string;
  /** A newly suggested Shoggoth provider ID must never update an existing route. */
  creationId?: string;
  name: string;
  baseUrl: string;
  model: string;
  api?: string;
  // 多选保存（R314 弹窗）：选中的模型 id 集合=该端点在聊天列表的唯一真相；
  // 后端据此走整条目条件写并强制 discover_models:false。缺省=老的单模型语义。
  models?: string[];
  // 编辑已有端点时留空 = 保持原 key
  apiKey?: string;
  agentId?: string;
  credentialScope?: "provider";
  baseHash?: string;
  /** 验 Key 的专用探针 path（OpenClaw 检测按钮用；缺省探 /models）。 */
  probePath?: string;
  contextLength?: number;
  discoverModels?: boolean;
  makeDefault?: boolean;
}

export interface CustomEndpointValidation {
  ok: boolean;
  reachable: boolean;
  message: string;
  models: string[];
  suggestedModels?: string[];
  /** Optional stable discovery error code; remote error bodies are not required. */
  code?: string;
}

// Editable custom model-config subset (user-defined providers; management UI).
export interface CustomModelEntry {
  advanced?: Record<string, unknown>;
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  // 该模型在 getModels() 目录行里的裸 id（目录行 provider = 配置键；
  // 页面用 `${provider}:${catalogId}` 复合键匹配卡片）
  catalogId: string;
}
export interface CustomModelProvider {
  key: string;
  name?: string;
  baseUrl: string;
  api?: string;
  hasApiKey: boolean;
  // "config" = 端点+模型都在配置文件里（可增删模型）；
  // "env" = 内置目录 provider，凭证在环境变量里（只能改 Key/端点，models 恒空）；
  // "auth" = 内置目录 provider，凭证在 auth-profiles（只能换 Key / 删除授权，
  //          端点由网关内置，models 恒空）
  source: "config" | "env" | "auth";
  // false = 纯凭证池 provider（OAuth/CLI 登录，如 openai-codex）：没有可写的
  // Key/端点变量，编辑表单不渲染；「删除」只清凭证池（撤销授权）。
  editable: boolean;
  // env 类：目录里已有模型 ⇒ 已能用（可能靠 OAuth/CLI/中转认证，未必靠 env Key）
  authenticated?: boolean;
  keyEnv?: string;
  baseUrlEnv?: string;
  hasBaseUrl?: boolean;
  // 凭证池条目数（Hermes credential_pool）。>0 而 hasApiKey=false ⇒ 凭证来自
  // gh CLI / OAuth / 手工添加，而非环境变量。
  poolCount?: number;
  profiles?: string[];
  models: CustomModelEntry[];
}

// 一条凭证池记录（轮换 key，脱敏）。
export interface ProviderCredential {
  index: number; // 1-based，删除时用
  id?: string;
  label?: string;
  authType?: string;
  source?: string; // "env:XXX_API_KEY" | "gh_cli" | "manual" | "claude_code" | …
  lastStatus?: string; // "ok" | "exhausted" | …
  requestCount?: number;
  hasRefresh?: boolean;
  tokenPreview?: string;
}
export interface ModelConfig {
  providers: CustomModelProvider[];
}
export interface AddModelSpec {
  providerKey: string;
  // 建**新** provider 必须显式声明 "new"：校验层默认按 "existing" 走，缺这行 preflight
  // 直接 blocked（provider_not_found）——R370 前的「添加自定义 Provider」就是漏了它，
  // 一路 409 建不出东西。给既有 provider 加模型时留空即可。
  providerMode?: "existing" | "new";
  baseUrl?: string;
  apiKey?: string;
  api?: string;
  model: {
    id: string;
    name?: string;
    contextWindow?: number;
    maxTokens?: number;
    reasoning?: boolean;
  };
}

// Configurable env var / API key (Hermes-only; values redacted in listings).
export interface EnvVar {
  key: string;
  isSet: boolean;
  redactedValue: string | null;
  description: string;
  url: string | null;
  category: string;
  isPassword: boolean;
  advanced: boolean;
  // 用到该 key 的工具名
  tools?: string[];
  // 渠道页拥有的平台凭证（密钥面板隐藏它们，避免与渠道配置重复）
  channelManaged?: boolean;
  // 用户自己加进 .env、不在任何目录里的键
  custom?: boolean;
  // provider 归属（模型页据此把 Key/端点归到对应 provider 组）
  provider?: string;
  providerLabel?: string;
}

type OAuthQuotaCredits =
  | { kind: "present" | "unlimited" }
  | { kind: "balance"; amount: number; unit: "credits" | "USD" | "CNY" }
  | {
      kind: "wallets";
      wallets: Array<{ kind: "recharge" | "bonus"; amount: number; unit: "USD" | "CNY" }>;
    };

export type OAuthAccountQuota =
  | { status: "unsupported" }
  | { status: "unavailable" }
  | {
      status: "available";
      checkedAt: number;
      accountName?: string;
      quotaScope?: string;
      windows: Array<{
        label: string | null;
        durationMinutes: number | null;
        usedPercent: number;
        resetsAt: number | null;
      }>;
      credits?: OAuthQuotaCredits;
      resetCredits?: number;
    };

// 可交互登录的 provider（OAuth 或外部 CLI）。原生 Runtime 登录态按
// RuntimeAccount 共享；connectedProfiles 列出引用该账号的逻辑 Agent。
export interface OAuthProvider {
  id: string;
  name: string;
  // pkce = 浏览器授权后粘贴 code；device_code = 展示码 + 轮询；external = 交给外部 CLI；
  // browser = 后端在应用内发起登录，浏览器里完成后轮询自动连接；
  // providers = 先选模型服务商与登录方式（OpenCode），再走 browser 或保存 API Key
  flow: "pkce" | "device_code" | "external" | "browser" | "providers";
  cliCommand: string;
  /** 缺省 true。false = 当前主机不可运行（远程网关或 CLI 未安装）。 */
  cliRunnable?: boolean;
  docsUrl: string;
  disconnectHint: string | null;
  disconnectCommand: string | null;
  disconnectable: boolean;
  canReadQuota?: boolean;
  quotaScope?: string | null;
  cachedQuota?: Extract<OAuthAccountQuota, { status: "available" }>;
  /**
   * The app-level switch of a native CLI (an id in `disabledBackends`).
   * Disconnecting hides its agents and entries without signing out; its login
   * state and records are intact on reconnect.
   */
  connection?: { id: string; enabled: boolean };
  status: {
    loggedIn: boolean;
    source: string | null;
    sourceLabel: string | null;
    tokenPreview: string | null;
    expiresAt: string | null;
    hasRefreshToken: boolean;
    error: string | null;
    // 外部 CLI 已写入安全凭证，但 Runtime 尚未完成一次无副作用的在线证明。
    // 此时不能显示为 Connected，也不应误报登录失败。
    verification?: "unverified" | "incompatible";
    readiness?: RuntimeStatus["readiness"];
  };
  connectedProfiles: string[];
}
export interface OAuthProvidersSnapshot {
  providers: OAuthProvider[];
  profiles: string[];
}
// OpenClaw「提供方」页签的 provider 目录卡（快照∪config∪auth 三源合并，见
// openclaw-backend.getProviderDirectory）。
export interface ProviderDirectoryEntry {
  id: string;
  label: string;
  logoKey: string;
  getKeyUrl: string | null;
  /** Existing config providers use update-provider. Managed creation needs exact catalog metadata. */
  inConfig: boolean;
  /** Managed credentials require a Service/Worker model transaction. Omitted for legacy providers. */
  writeMode?: "managed-model-change" | "native-config";
  /** Official config revision displayed by the native Provider card. */
  configRevision?: string;
  api: string | null;
  baseUrl: { value: string | null; defaultValue: string | null; editable: boolean };
  key: {
    configured: boolean;
    statusUnknown?: boolean;
    editable?: boolean;
    editReason?:
      | "transaction_unavailable"
      | "endpoint_required"
      | "provider_metadata_required"
      | null;
    /** Config keys need updateProvider; legacy auth-profile keys may be deleted directly. */
    clearable: boolean;
    source: "config" | "auth-profile" | null;
    /** 本机网关的密钥摘要（sk-o...c2f8）；远程 null → UI 显示「已设置」。 */
    redacted: string | null;
  };
  /** 检测按钮的专用探针 path（openrouter 的 /key 这类；null = 探 /models）。 */
  keyProbePath: string | null;
  configured: boolean;
  /** true = 不在 OpenClaw 插件目录（预设快照）里 → 归「自定义端点」卡；false = 预设家归目录卡。 */
  custom: boolean;
  modelsCount: number;
  /** Real first catalog model ID; a managed provider cannot be created when this is absent. */
  defaultModelId: string | null;
  oauth: Array<{ choiceId: string; method: string; label: string }>;
}
export interface ProviderDirectory {
  supported: boolean;
  providers?: ProviderDirectoryEntry[];
}
// flow "providers": a model provider a runtime signs into, its methods and the
// inputs each method asks for (a prompt shows only when its `when` matches).
export interface OAuthLoginPrompt {
  type: "text" | "select";
  key: string;
  message: string;
  placeholder: string | null;
  options: Array<{ label: string; value: string; hint: string | null }>;
  when: { key: string; op: "eq" | "neq"; value: string } | null;
}
export interface OAuthLoginMethod {
  index: number;
  type: "oauth" | "api";
  label: string;
  prompts: OAuthLoginPrompt[];
}
export interface OAuthLoginProviderOption {
  id: string;
  name: string;
  connected: boolean;
  methods: OAuthLoginMethod[];
}
export interface OAuthLoginTarget {
  providerId: string;
  method: number;
  inputs: Record<string, string>;
}

export interface OAuthStartSession {
  sessionId: string;
  flow: string;
  expiresIn: number;
  authUrl: string | null;
  verificationUrl: string | null;
  userCode: string | null;
  profile: string;
}

// token 用量仪表盘 (see backend getUsageSeries/getUsageBreakdown()).
export interface UsageTokenParts {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}
export interface UsageDailyPoint extends UsageTokenParts {
  missingCostEntries?: number;
  estimatedCostEntries?: number;
  date: string; // YYYY-MM-DD
  totalTokens: number;
  totalCost: number;
}
export interface UsageTotals extends UsageTokenParts {
  totalTokens: number;
  totalCost: number;
  inputCost?: number;
  outputCost?: number;
  cacheReadCost?: number;
  cacheWriteCost?: number;
  missingCostEntries?: number;
  estimatedCostEntries?: number;
}
export interface UsageSeries {
  availability?: "complete" | "partial" | "unavailable";
  availabilityReason?: "unsupported-range";
  daily: UsageDailyPoint[];
  totals: UsageTotals;
  cacheStatus?: string; // "fresh" | "refreshing"（网关冷扫描中，数值为全零快照）
}
export interface UsageModelRank extends UsageTokenParts {
  model: string;
  provider?: string;
  count?: number; // 消息数（OpenClaw）
  totalTokens: number;
  totalCost: number;
}
export interface UsageAgentRank extends UsageTokenParts {
  agentId: string;
  totalTokens: number;
  totalCost: number;
}
export interface UsageSourceRank extends UsageTokenParts {
  id: string;
  label: string;
  kind: "agent" | "profile";
  backendId: string;
  profile?: string;
  model?: string;
  provider?: string;
  totalTokens: number;
  totalCost: number;
}
export interface UsageChannelRank extends UsageTokenParts {
  channel: string;
  totalTokens: number;
  totalCost: number;
}
export interface UsageToolStat {
  name: string;
  count: number;
}
export interface UsageToolStats {
  totalCalls: number;
  uniqueTools: number;
  tools: UsageToolStat[];
}
export interface UsageLatency {
  count: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  p95Ms: number;
}
export interface UsageDailyLatency {
  date: string;
  count: number;
  avgMs: number;
  p95Ms: number;
}
export interface UsageModelDailyPoint {
  date: string;
  model: string;
  provider?: string;
  tokens: number;
  cost: number;
}
export interface UsageDailyActivity {
  date: string;
  messages: number;
  toolCalls: number;
  /** 缺省 = 该后端无错误信号（如 Hermes），UI 据此隐藏整条错误线（R211）。 */
  errors?: number;
  tokens: number;
  cost: number;
}
export interface UsageMessageStats {
  total: number;
  user: number;
  assistant: number;
  toolCalls: number;
  errors: number;
}
export interface UsageTopSession {
  key: string;
  label?: string;
  /** 人类可读的会话主题（Hermes=会话标题；OpenClaw=首条用户消息截断）；缺省回退 label/key */
  title?: string;
  /** 物理 transcript id（仅文件扫描源提供），传给 getSessionPreview 精确定位 */
  sessionId?: string;
  agentId?: string;
  channel?: string;
  model?: string; // 最后使用的模型（models 缺省时的回退显示）
  models?: { model: string; tokens: number }[]; // 按模型拆分的 token 明细，降序；仅逐消息数据源提供
  totalTokens: number;
  totalCost: number;
  updatedAt?: number;
}
export interface UsageBreakdown {
  runtimes?: Array<
    UsageTokenParts & {
      runtime: string | null;
      runtimeAccountId: string | null;
      totalTokens: number;
      totalCost: number;
    }
  >;
  availability?: "complete" | "partial" | "unavailable";
  availabilityReason?: "unsupported-range";
  byModel: UsageModelRank[];
  byAgent: UsageAgentRank[];
  bySource?: UsageSourceRank[];
  byChannel?: UsageChannelRank[];
  tools?: UsageToolStats;
  latency?: UsageLatency;
  dailyLatency?: UsageDailyLatency[];
  modelDaily?: UsageModelDailyPoint[];
  dailyActivity?: UsageDailyActivity[];
  messages?: UsageMessageStats;
  topSessions?: UsageTopSession[];
  missingCostEntries?: number;
  totals: UsageTotals;
  cacheStatus?: string;
  sourceKind?: "agent" | "profile";
  scanLimit?: number;
}

// One skill from a backend (see backend getSkills()). Read-only in the UI.
export interface UnifiedSkill {
  name: string;
  title?: string;
  description: string;
  enabled: boolean;
  backendId: string; // "openclaw" | "hermes"
  category?: string;
  emoji?: string;
  id?: string;
  version?: string;
  source?: "builtin" | "user" | "learned";
  learnedRevision?: number;
  globalEnabled?: boolean;
  globalSettingRevision?: number;
  contentHash?: string;
  requiredTools?: string[];
  requiredRuntimeCapabilities?: string[];
  sourceCompatibility?: string[];
  eligible?: boolean;
  ineligibleReason?: string | null;
  profileId?: string;
  agentId?: string;
  agentName?: string;
  registryRevision?: string;
  registryVersion?: number;
  profileRevision?: number;
  usageCount?: number;
  usageAgents?: Record<string, number>;
}

export interface NativeSkillPage {
  supported: true;
  skills: UnifiedSkill[];
  registryRevision: string;
  registryVersion: number;
  profileRevision: number;
  queryRevision: string;
  pageIndex: number;
  pageCount: number;
  total: number;
  enabledCount: number;
  usedCount: number;
  usageSupported: boolean;
  matchCount: number;
}

export interface DisabledStandaloneMcpPage {
  revision: number;
  totalDisabled: number;
  items: Array<{
    id: string;
    name: string;
    commandLabel: string;
    cwdLabel: string;
    argCount: number;
    updatedAt: number;
  }>;
  nextCursor: number;
  hasMore: boolean;
}

export interface StandaloneMcpRebindResult {
  revision: number;
  id: string;
  enabled: false;
  activationToken: string;
}

export interface StandaloneMcpActivateResult {
  revision: number;
  id: string;
  enabled: true;
  toolCount: number;
}

// "哪个 agent 把哪个 skill 读进过上下文"（见 backend getSkillUsage()）。形状与
// BackendCliUsage 一致，skills[skillName][agentId] = 次数。
export interface BackendSkillUsage {
  backend: string;
  supported: boolean;
  reason?: string;
  skills: Record<string, Record<string, number>>;
  scanLimit?: number;
}

// ---- Workboard (OpenClaw gateway plugin) enums ----
export type WorkboardPriority = "low" | "normal" | "high" | "urgent";
export type WorkboardTemplateId = "bugfix" | "docs" | "release" | "pr_review" | "plugin";
// Official workboard status enum (columns come from the gateway's list response).
export type WorkboardStatus =
  | "triage"
  | "backlog"
  | "todo"
  | "scheduled"
  | "ready"
  | "running"
  | "review"
  | "blocked"
  | "done";
// Card lifecycle derived from the linked gateway task/session (official Vp states).
export type WorkboardLifecycleState =
  | "running"
  | "succeeded"
  | "failed"
  | "stale"
  | "idle"
  | "missing"
  | "unlinked";
export type WbGatewayTaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out";

// Per-card badge counts (OpenClaw workboard); each omitted when zero/false.
export interface TaskCardBadges {
  comments?: number;
  attempts?: number;
  proof?: number;
  artifacts?: number;
  diagnostics?: number;
  links?: number;
  claimed?: boolean;
  stale?: boolean;
  failures?: number;
}

// Kanban board item (see backend getTaskBoard()). Each backend defines its own columns.
export interface UnifiedTask {
  id: string;
  title: string;
  excerpt?: string;
  column: string;
  assignee?: string; // Hermes (legacy)
  priority?: number; // Hermes (legacy numeric)
  backendId: string;
  // Hermes kanban rich-card additions (all optional → render by presence):
  tenant?: string;
  commentCount?: number;
  linkCount?: { parents: number; children: number };
  progress?: { done: number; total: number };
  warnings?: { count: number; highestSeverity: string };
  createdAt?: number; // epoch ms (tooltip)
  age?: { createdAgeSeconds?: number; startedAgeSeconds?: number };
  // OpenClaw workboard additions (all optional → page renders by presence, not backend id):
  priorityLevel?: WorkboardPriority;
  labels?: string[];
  agentId?: string;
  sessionKey?: string;
  position?: number;
  live?: boolean;
  updatedAt?: number;
  badges?: TaskCardBadges;
  lastEvent?: { kind: string; at: number };
  /** OpenClaw workboard: the raw official card + server-derived lifecycle (1:1 view renders from this). */
  wb?: WorkboardCard;
  /** Cross-backend Kanban projection. rawStatus is never discarded when columns collapse. */
  rawStatus?: string;
  taskKey?: string;
  projectKey?: string;
  sourceBoard?: string;
  sourceKind?: "workboard" | "hermes" | "native";
  agentKey?: string;
  scheduledAt?: number;
  archivedAt?: number;
}
export interface TaskColumn {
  id: string;
  name: string;
  tasks: UnifiedTask[];
}
// Board-level feature flags so the page branches on CAPABILITY, not backend id.
export interface TaskBoardCapabilities {
  kind?: "workboard" | "files" | "hermes" | "native";
  drag?: boolean;
  archive?: boolean;
  hardDelete?: boolean;
  sessionHandoff?: boolean;
  run?: boolean;
  retry?: boolean;
  manualComplete?: boolean;
  labels?: boolean;
  comments?: boolean; // OpenClaw workboard: operator notes (workboard.cards.comment)
  priorities?: WorkboardPriority[];
  templates?: WorkboardTemplateId[];
  // Hermes parity gates (Slice 2-7 controls read these):
  boards?: boolean;
  orchestration?: boolean;
  tenants?: boolean;
  lanes?: boolean;
  diagnostics?: boolean;
  dispatch?: boolean;
  links?: boolean;
  progress?: boolean;
  archived?: boolean;
  /** 可直接移入的列 id 白名单；缺省 = 全部列都可（OpenClaw）。KAN-004。 */
  moveTargets?: string[];
  // 官方 Hermes kanban 独有能力（每项只被 UI 消费一次）：
  attachments?: boolean; // 抽屉附件区（上传/下载/删）
  modelOverride?: boolean; // 每任务模型覆盖
  boardSettings?: boolean; // 板设置（名/描述/项目目录）
  profiles?: boolean; // 编排面板的 profile 描述编辑
  homeChannels?: boolean; // 每任务的 home 频道通知开关
  completionSummary?: boolean; // 移到 done 必须填完成摘要
  bulkDelete?: boolean; // 批量永久删除 / 垃圾桶拖放
  workspaceKinds?: string[]; // 建卡可选的工作区类型
}

// 看板前端偏好（Hermes GET /config）。取不到 = null，页面用自身默认值。
export interface TaskBoardConfig {
  defaultTenant?: string;
  laneByProfile?: boolean;
  includeArchivedByDefault?: boolean;
  renderMarkdown?: boolean;
}
// 任务级模型覆盖的候选目录（按 provider 分组）。空 providers → 自由文本输入。
export interface TaskModelOptions {
  providers: { slug: string; label: string; models: string[] }[];
}
// 编排面板的 profile 行（比 board.assignees 多带描述 / 默认标记）。
export interface BoardProfile {
  name: string;
  description?: string;
  descriptionAuto?: boolean;
  isDefault?: boolean;
  model?: string;
  provider?: string;
  skillCount?: number;
}
// Worker 日志（含尾巴截断元信息）。
export interface TaskLog {
  content: string;
  exists: boolean;
  sizeBytes?: number;
  truncated?: boolean;
  path?: string;
}
// 每任务的 home 频道通知开关。
export interface TaskHomeChannel {
  platform: string;
  name?: string;
  chatId?: string;
  threadId?: string;
  subscribed: boolean;
}
export interface BulkTaskPatch {
  status?: string;
  assignee?: string; // "" = 解除指派
  priority?: number;
  archive?: boolean;
  result?: string;
  summary?: string;
  reclaimFirst?: boolean;
  modelOverride?: string;
  providerOverride?: string;
  clearModelOverride?: boolean;
}
export interface BulkTaskResult {
  total: number;
  failed: number;
  failedIds?: string[];
  errors?: string[];
}

// 板级诊断行（有活跃诊断的任务，见 backend getTaskDiagnostics()，GAP-002）。
export interface TaskDiagnosticsRow {
  taskId: string;
  taskTitle: string;
  taskStatus?: string;
  taskAssignee?: string;
  diagnostics: { severity: string; kind?: string; message: string }[];
}
export interface TaskBoard {
  columns: TaskColumn[];
  capabilities?: TaskBoardCapabilities;
  tenants?: string[]; // Hermes: distinct task tenants (Slice 2 filter)
  assignees?: string[]; // Hermes: known profiles (Slice 2 filter)
  // OpenClaw workboard extras (official page inputs):
  statuses?: string[]; // ordered status/column ids from the gateway
  sessions?: WbSession[]; // session select options + lifecycle display
  agents?: WbAgents; // agent filter/assignment (incl. defaultId + runtime)
  refreshError?: string; // diagnostics refresh failed (non-fatal, official tone)
  error?: string; // cards.list failed (plugin disabled / gateway down)
}
// Hermes multi-board (Slice 4): one project board among many.
export interface KanbanBoard {
  id?: string;
  slug: string;
  /** Logical cross-backend project identity; storage slugs may remain globally unique. */
  projectKey?: string;
  name: string;
  description?: string;
  icon?: string;
  total: number;
  current?: boolean;
  profileId?: string;
  agentId?: string;
  profileName?: string;
  backendId?: string;
  /** 板级项目目录 + 由它推导的工作区类型；建卡表单的默认值来源。 */
  defaultWorkdir?: string;
  defaultWorkspaceKind?: string;
}

export type CanonicalKanbanStatus =
  | "triage"
  | "ready"
  | "in_progress"
  | "review"
  | "blocked"
  | "done"
  | "archived";
export interface FederatedKanbanSource {
  backendId: string;
  backendName: string;
  kind: "workboard" | "hermes" | "native";
  boardId?: string;
  slug?: string;
  projectKey: string;
  agentId?: string;
  total: number;
  capabilities?: TaskBoardCapabilities;
}
export interface FederatedKanbanProject {
  key: string;
  name: string;
  description?: string;
  total: number;
  sources: FederatedKanbanSource[];
}
export interface FederatedTaskBoard {
  project: FederatedKanbanProject;
  projects: FederatedKanbanProject[];
  columns: TaskColumn[];
  agents: UnifiedAgent[];
  errors: { backendId: string; stage: string; error: string }[];
}
// Hermes orchestration settings (Slice 5). autoDecompose=true → "Auto" mode.
export interface Orchestration {
  orchestratorProfile?: string;
  defaultAssignee?: string;
  autoDecompose: boolean;
  autoPromoteChildren: boolean;
  resolvedOrchestratorProfile?: string;
  resolvedDefaultAssignee?: string;
  activeProfile?: string;
}

export interface TaskComment {
  author: string;
  body: string;
  createdAt?: string | number;
}
export interface TaskRun {
  sessionKey?: string;
  id?: string;
  status?: string;
  outcome?: string;
  startedAt?: number | null;
  finishedAt?: number | null;
  summary?: string;
  error?: string;
  profile?: string;
  metadata?: Record<string, unknown>;
}
export interface TaskDiagnosticAction {
  /** 官方可扩展：未知 kind 由 UI 降级成只读行，不许崩。 */
  kind:
    | "claim"
    | "unblock"
    | "reassign"
    | "add_proof"
    | "open_session"
    | "reclaim"
    | "comment"
    | "cli_hint"
    | "open_docs"
    | string;
  label: string;
  suggested?: boolean;
  payload?: { command?: string; url?: string; reclaim_first?: boolean; [k: string]: unknown };
}
export interface TaskDiagnostic {
  severity: string;
  kind: string;
  message: string; // = title (back-compat)
  title?: string;
  detail?: string;
  data?: Record<string, unknown>;
  actions?: TaskDiagnosticAction[];
}
export interface TaskEvent {
  id?: string;
  kind: string;
  at: number;
  fromStatus?: string;
  toStatus?: string;
  payload?: Record<string, unknown>;
}
/** 子任务结果（官方抽屉 Child Results：父卡自己常常没有 result）。 */
export interface TaskChildResult {
  id: string;
  title: string;
  status: string;
  result?: string;
  latestSummary?: string;
}
export interface TaskProof {
  id: string;
  status: "passed" | "failed" | "skipped" | "unknown";
  createdAt: number;
  label?: string;
  command?: string;
  url?: string;
  note?: string;
}
export interface TaskArtifact {
  id: string;
  createdAt: number;
  label?: string;
  url?: string;
  path?: string;
  mimeType?: string;
  status?: AgentManagedFile["status"];
}
export interface TaskLink {
  id: string;
  type: "parent" | "child" | "blocks" | "blocked_by" | "relates_to";
  createdAt: number;
  targetCardId?: string;
  title?: string;
  url?: string;
}
export interface TaskAttachment {
  id: string;
  filename: string;
  size?: number;
  contentType?: string;
  uploadedBy?: string;
  createdAt?: number;
}
export interface TaskExecution {
  id: string;
  kind: string;
  engine?: string;
  mode?: string;
  status: string;
  model?: string;
  sessionKey?: string;
  runId?: string;
  startedAt?: number;
  updatedAt?: number;
}

// ---- OpenClaw workboard: the raw official card (workboard.cards.list shape) ----
export interface WbComment {
  id: string;
  body: string;
  createdAt: number;
  updatedAt?: number;
}
export interface WbAttempt {
  id: string;
  status: "running" | "succeeded" | "failed" | "blocked" | "stopped";
  startedAt: number;
  endedAt?: number;
  engine?: string;
  mode?: string;
  model?: string;
  sessionKey?: string;
  runId?: string;
  error?: string;
}
export interface WbAttachment {
  id: string;
  cardId?: string;
  createdAt: number;
  fileName: string;
  byteSize: number;
  mimeType?: string;
  note?: string;
}
export interface WbWorkerLog {
  id: string;
  createdAt: number;
  level: "info" | "warning" | "error";
  message: string;
}
export interface WbDiagnostic {
  kind: string;
  severity: "warning" | "error" | "critical";
  title: string;
  detail?: string;
  lastSeenAt?: number;
  count?: number;
}
export interface WbNotification {
  id: string;
  kind: string;
  createdAt: number;
  message: string;
}
export interface WbWorkspace {
  kind: string;
  path?: string;
  branch?: string;
}
export interface WbAutomation {
  tenant?: string;
  boardId?: string;
  idempotencyKey?: string;
  skills?: string[];
  workspace?: WbWorkspace;
  scheduledAt?: number;
  summary?: string;
  createdCardIds?: string[];
  dispatchCount?: number;
  lastDispatchAt?: number;
}
export interface WbMetadata {
  attempts?: WbAttempt[];
  comments?: WbComment[];
  links?: TaskLink[];
  proof?: TaskProof[];
  artifacts?: TaskArtifact[];
  attachments?: WbAttachment[];
  workerLogs?: WbWorkerLog[];
  workerProtocol?: { state: string; updatedAt?: number; detail?: string };
  automation?: WbAutomation;
  claim?: { ownerId: string; claimedAt?: number; lastHeartbeatAt?: number; expiresAt?: number };
  diagnostics?: WbDiagnostic[];
  notifications?: WbNotification[];
  templateId?: WorkboardTemplateId;
  archivedAt?: number;
  stale?: { detectedAt: number; lastSessionUpdatedAt?: number; reason: string };
  lifecycleStatusSourceUpdatedAt?: number;
  failureCount?: number;
}
// Server-computed lifecycle view (inputs of the official St/Ct/health helpers).
export interface WbLifecycleView {
  state: WorkboardLifecycleState;
  session: {
    key: string;
    name: string;
    status?: string;
    hasActiveRun?: boolean;
    abortedLastRun?: boolean;
    updatedAt?: number;
  } | null;
  task: {
    id: string;
    taskId: string;
    status: WbGatewayTaskStatus;
    title?: string;
    runtime?: string;
    deliveryStatus?:
      | "pending"
      | "delivered"
      | "session_queued"
      | "failed"
      | "dismissed"
      | "parent_missing"
      | "not_applicable";
    terminalOutcome?: "succeeded" | "blocked";
    startedAt?: string | number;
    endedAt?: string | number;
    progressSummary?: string;
    terminalSummary?: string;
    error?: string;
    runId?: string;
    sessionKey?: string;
    childSessionKey?: string;
    ownerKey?: string;
  } | null;
}
export interface WorkboardCard {
  id: string;
  title: string;
  notes?: string;
  status: string;
  priority: WorkboardPriority;
  labels: string[];
  agentId?: string;
  sessionKey?: string;
  runId?: string;
  taskId?: string;
  sourceUrl?: string;
  execution?: TaskExecution;
  position: number;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
  events?: TaskEvent[];
  metadata?: WbMetadata;
  archived: boolean; // derived: !!metadata.archivedAt
  lifecycle?: WbLifecycleView; // server-computed per refresh
}
export interface WbSession {
  key: string;
  label?: string;
  displayName?: string;
  kind?: string;
  archived?: boolean;
  status?: string;
  hasActiveRun?: boolean;
  abortedLastRun?: boolean;
  updatedAt?: number;
}
export interface WbAgents {
  defaultId?: string;
  agents: { id: string; name: string; runtimeId?: string }[];
}
// workboard.cards.dispatch summary (official Sp counts).
export interface WbDispatchSummary {
  started: number;
  failures: number;
  promoted: number;
  blocked: number;
  reclaimed: number;
  orchestrated: number;
}

// Full task detail (see backend getTask()).
export interface UnifiedTaskDetail {
  id: string;
  title: string;
  body: string;
  column: string;
  assignee?: string;
  priority?: number;
  summary?: string;
  comments?: TaskComment[];
  runs?: TaskRun[];
  diagnostics?: TaskDiagnostic[];
  raw?: string;
  backendId: string;
  // OpenClaw workboard additions:
  priorityLevel?: WorkboardPriority;
  labels?: string[];
  agentId?: string;
  sessionKey?: string;
  templateId?: WorkboardTemplateId;
  execution?: TaskExecution;
  events?: TaskEvent[];
  proof?: TaskProof[];
  artifacts?: TaskArtifact[];
  links?: TaskLink[];
  // Hermes detail extras (Slice 6):
  tenant?: string;
  result?: string;
  workspaceKind?: string;
  workspacePath?: string;
  skills?: string[];
  goalMode?: boolean;
  goalMaxTurns?: number;
  createdBy?: string;
  linkIds?: { parents: string[]; children: string[] };
  attachments?: TaskAttachment[];
  childResults?: TaskChildResult[];
  /** 最近一次 run 的 summary；官方 Result 区在 result 缺席时退到它。 */
  latestSummary?: string;
  blockReason?: string;
  /** 每任务模型覆盖（provider 可空 = 只覆盖模型名）。 */
  modelOverride?: string;
  providerOverride?: string;
  createdAt?: number;
  updatedAt?: number;
  startedAt?: number;
  completedAt?: number;
}
export type WorkboardEngine = "codex" | "claude";
export type WorkboardRunMode = "autonomous" | "manual" | "retry";
export interface TaskRunResult {
  sessionKey?: string;
  runId?: string;
  retryOf?: string;
  runStarted?: boolean;
  status?: string;
  runError?: unknown;
}

// Create/edit spec for POST/PUT /__api/tasks.
export interface TaskInput {
  board?: string;
  boardId?: string;
  title?: string;
  body?: string;
  column?: string;
  assignee?: string;
  priority?: number;
  // OpenClaw workboard additions:
  status?: string;
  priorityLevel?: WorkboardPriority;
  labels?: string[];
  agentId?: string;
  sessionKey?: string;
  templateId?: WorkboardTemplateId;
  // Hermes create extras (Slice 6):
  tenant?: string;
  skills?: string[];
  goalMode?: boolean;
  goalMaxTurns?: number;
  // Hermes 建卡补齐：工作区（scratch=完成即删）/父任务/triage 落列/模型覆盖。
  workspaceKind?: string;
  workspacePath?: string;
  parents?: string[];
  triage?: boolean;
  modelOverride?: string;
  providerOverride?: string;
  clearModelOverride?: boolean;
  // 完成摘要（status=done 时一并 PATCH，写入 result+summary）。
  result?: string;
  summary?: string;
  blockReason?: string;
}

// CLI page (host-level $PATH scan, see app/cli-scanner.js).
export interface CliTool {
  name: string;
  path: string;
  category: string;
  version?: string | null;
  // Install provenance (R77+): system | homebrew | homebrew-dep | npm | pyenv |
  // cargo | local | other. userInstalled = the user put it here on purpose
  // (excludes OS built-ins, version-manager shims, transitive Homebrew deps).
  source?: string;
  userInstalled?: boolean;
}
export interface CliCategory {
  id: string;
  label: string;
  order: number;
}
// Per-backend aggregate of which host CLI commands the backend's agents have
// actually invoked (bash/exec tool calls), as { commandName: { agentId: count } }.
// OpenClaw local only; other backends return supported:false. The CLI page joins
// this against getClis() to show per-agent usage + totals. scanLimit (when set) =
// only the newest N sessions were scanned (older skipped for performance).
export interface BackendCliUsage {
  backend: string;
  supported: boolean;
  reason?: string;
  commands: Record<string, Record<string, number>>;
  scanLimit?: number;
}
// Lazy per-tool reference info (fetched when the detail drawer opens).
export interface CliInfo {
  version: string | null;
  summary: string | null;
  help: string | null;
}

// One agent for the 代理 page (see backend listAgents()).
export interface UnifiedAgent {
  codexAutomationOwner?: boolean;
  id: string;
  name: string;
  model?: string;
  provider?: string;
  runtime?: string;
  runtimeAccountId?: string;
  environmentKind?: "native-user" | "shoggoth-managed";
  sharedAgentCount?: number;
  fallbacks?: string[];
  workspace?: string;
  isDefault?: boolean;
  protected?: boolean;
  archived?: boolean;
  lifecycleState?:
    | "active"
    | "updating"
    | "provisioning"
    | "archiving"
    | "archive-repair"
    | "archived"
    | "restoring";
  updatedAt?: number;
  createdAt?: number | null;
  backendId: string;
  backendName?: string;
  sourceKind?: "workboard" | "hermes" | "native";
  agentKey?: string;
  kanbanAssignee?: string;
}

export interface AgentFileMeta {
  name: string;
  size?: number;
  modifiedAt?: number;
  readOnly?: boolean;
}
export interface AgentFileContent {
  name: string;
  content: string;
  missing?: boolean;
  revision?: number | string | null;
  readOnly?: boolean;
  localDirectory?: string;
}
export interface AgentChannel {
  id: string;
  type?: string;
  status?: string;
  label?: string;
}
// Archived (sealed/rotated-out) transcript segments preceding a session's live
// transcript. The gateway reset-archives a session on a role-ordering conflict
// (renames <id>.jsonl → <id>.jsonl.reset.<ts>), so chat.history stops serving it.
export interface ArchiveSegment {
  sessionId: string;
  sealedAt: number | null;
  fromReset: boolean;
  truncated?: boolean;
  messages: unknown[]; // raw chat.history-shaped records; ChatPage normalize()s them
}
export interface SessionArchive {
  supported: boolean;
  reason?: string;
  segments: ArchiveSegment[];
}
export interface SessionArtifactItem {
  path: string;
  fileId?: string;
  name: string;
  area: string;
  size?: number;
  mtimeMs: number;
  ext?: string;
  kind: "doc" | "image" | "data" | "other";
}
export interface SessionArtifactsResult {
  supported: boolean;
  reason?: string;
  approximate?: boolean;
  sinceMs?: number;
  total?: number;
  items: SessionArtifactItem[];
}
export interface InspirationActivity {
  runId: string;
  /** The same error text shown by Chat, scoped to this run; absent on older hosts. */
  errorMessage?: string | null;
  trajectory: {
    supported: boolean;
    reason: string | null;
    parts: (import("./lib/turnTimeline").TimelinePartLike & { id: string; ts: number | null })[];
    truncated: boolean;
  };
  artifacts: {
    supported: boolean;
    reason: string | null;
    items: SessionArtifactItem[];
    hasMore: boolean;
  };
}
export interface GlobalChatSearchHit {
  backendId: string;
  agentId: string;
  agentName: string;
  key: string;
  sessionId?: string;
  messageId?: string;
  snippet: string;
  ts: number | null;
  role?: string;
}
export interface GlobalGroupChatSearchHit {
  kind: "group";
  groupName: string;
  ownerScope: string;
  authorName?: string;
  message: GroupChatMessage;
  snippet: string;
  ts: number | null;
}
export interface GlobalChatSearchResult<Hit = GlobalChatSearchHit> {
  query: string;
  offset: number;
  searchedAgents: number;
  unsupportedAgents: number;
  failedAgents: number;
  groupSearch?: "complete" | "partial" | "unavailable";
  truncated: boolean;
  hasMore: boolean;
  nextOffset?: number;
  results: Hit[];
}
// Usage Top 会话行点击的 transcript 头部预览（GET /__api/sessions/preview）。
export interface SessionPreviewMessage {
  role: string; // "user" | "assistant"
  text: string;
  timestamp?: number;
  model?: string;
}
export interface SessionPreview {
  supported: boolean;
  reason?: string;
  title?: string;
  totalMessages?: number;
  /** 本页窗口起点（分页；UI 滑动逐步加载） */
  offset?: number;
  /** offset+messages.length 之后还有更多（UI 据此续拉） */
  truncated?: boolean;
  messages: SessionPreviewMessage[];
}

export interface AdvancedSessionMethodMap {
  "environments.list": boolean;
  "sessions.describe": boolean;
  "sessions.branches.list": boolean;
  "sessions.fork": boolean;
}

export interface EnvironmentWorkerSummary {
  providerId: string;
  state: string;
  ageMs?: number;
  idleMs?: number;
  tunnelStatus?: string;
  desktop?: boolean;
  desktopApps?: string[];
  attachedSessionCount?: number;
}

export interface EnvironmentSummary {
  id: string;
  type: string;
  label?: string;
  status: string;
  platform?: string;
  sessionHost?: boolean;
  trust?: string;
  desktop?: boolean;
  workerSlots?: { total: number; available: number };
  workerBundle?: { status: "installed" | "missing"; version?: string };
  lastConnectedAtMs?: number;
  lastDisconnectedAtMs?: number;
  lastSeenAtMs?: number;
  issues?: Array<{ code: string; action: string }>;
  worker?: EnvironmentWorkerSummary;
}

export interface EnvironmentProfileSummary {
  id: string;
  providerId: string;
  trust?: string;
  executionMode?: string;
  executionModes?: string[];
  machines?: Array<{
    id: string;
    label: string;
    cpu?: number;
    memoryGb?: number;
    default?: boolean;
  }>;
}

export interface EnvironmentInventory {
  supported: boolean;
  reason?: string;
  methods: AdvancedSessionMethodMap;
  environments: EnvironmentSummary[];
  profiles: EnvironmentProfileSummary[];
}

export interface SessionAdvancedSummary {
  key: string;
  agentId: string;
  kind?: string;
  label?: string;
  displayName?: string;
  derivedTitle?: string;
  lastMessagePreview?: string;
  createdAt?: number;
  updatedAt?: number;
  archived?: boolean;
  status?: string;
  model?: string;
  modelProvider?: string;
  activeLeafEntryId?: string;
  parentSessionKey?: string;
  forkSource?: { sessionKey: string; entryId: string };
  placement?: {
    state?: string;
    environmentId?: string;
    providerId?: string;
    profileId?: string;
    generation?: number;
    createdAtMs?: number;
    updatedAtMs?: number;
    stateChangedAtMs?: number;
    terminalReason?: string;
    terminalAtMs?: number;
  };
}

export interface SessionAdvancedDescription {
  supported: boolean;
  reason?: string;
  methods: AdvancedSessionMethodMap;
  session: SessionAdvancedSummary | null;
}

export interface SessionBranchSummary {
  leafEntryId: string;
  headline: string;
  messageCount: number;
  updatedAt?: string;
  active: boolean;
}

export interface SessionBranchesResult {
  supported: boolean;
  reason?: string;
  methods: AdvancedSessionMethodMap;
  branches: SessionBranchSummary[];
}

export interface SessionForkResult {
  supported: boolean;
  reason?: string;
  methods: AdvancedSessionMethodMap;
  sessionKey?: string;
  editorText?: string;
  editorAttachments?: Array<{ mimeType: string; data: string }>;
  attachmentsOmitted?: boolean;
}

export interface SessionBoardMethodMap {
  "board.get": boolean;
  "board.update": boolean;
  "board.widget.put": boolean;
  "board.widget.grant": boolean;
}

export interface SessionBoardTab {
  tabId: string;
  title: string;
  position: number;
  chatDock: "left" | "right" | "bottom" | "hidden";
}

export interface SessionBoardWidget {
  name: string;
  tabId: string;
  title?: string;
  content: { kind: "html" | "mcp-app" | "plugin" | "registered" | "unknown"; supported: false };
  presentation?: "card" | "full-bleed" | "frameless";
  heightMode?: "auto" | "fixed";
  sizeW: number;
  sizeH: number;
  position: number;
  grantState: "none" | "pending" | "granted" | "rejected";
  revision: number;
  instanceId?: string;
  accessSummary?: { networkOrigins: string[]; tools: string[] };
}

export interface SessionBoardSnapshot {
  sessionKey: string;
  revision: number;
  tabs: SessionBoardTab[];
  widgets: SessionBoardWidget[];
}

export type SessionBoardOp =
  | { kind: "tab_create"; tabId: string; title: string; chatDock?: SessionBoardTab["chatDock"] }
  | {
      kind: "tab_update";
      tabId: string;
      title?: string;
      chatDock?: SessionBoardTab["chatDock"];
      position?: number;
    }
  | { kind: "tab_delete"; tabId: string }
  | { kind: "tabs_reorder"; tabIds: string[] }
  | { kind: "widget_move"; name: string; tabId?: string; position?: number; after?: string }
  | {
      kind: "widget_resize";
      name: string;
      sizeW: number;
      sizeH: number;
      heightMode?: SessionBoardWidget["heightMode"];
    }
  | { kind: "widget_remove"; name: string };

/** A task a native Agent handed to its own background session (native chats). */
export type BackgroundTaskStatus =
  | "starting"
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_input"
  | "stopping"
  | "completed"
  | "failed"
  | "canceled"
  | "interrupted"
  | "needs_verification";
export type BackgroundTaskReportState = "none" | "pending" | "delivered" | "held" | "withheld";
export interface ChatSelectionAnchor {
  eventId: string;
  part: number;
  start: number;
  end: number;
}
export interface BackgroundTask {
  taskId: string;
  title: string;
  status: BackgroundTaskStatus;
  runtime: string;
  generation: number;
  /** The source conversation's WorkRun that dispatched the task. */
  sourceRunId: string | null;
  selection?: ChatSelectionAnchor;
  report: BackgroundTaskReportState;
  errorCode: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  startedAt: number | null;
}
export interface BackgroundTaskList {
  supported: boolean;
  tasks: BackgroundTask[];
}
export interface BackgroundTaskApproval {
  sessionKey: string;
  taskId: string;
}
export interface BackgroundTaskMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  runId: string | null;
  /** A public progress note rather than a reply. */
  activity: boolean;
}
export interface BackgroundTaskFile {
  fileId: string;
  name: string;
  generation: number;
  url: string | null;
}
export interface BackgroundTaskDetail {
  selectedText?: string;
  task: BackgroundTask;
  queuedFollowUps?: number;
  messages: BackgroundTaskMessage[];
  files: BackgroundTaskFile[];
  interaction: { runId: string; type: "approval" | "prompt"; payload: InteractiveRequestV1 } | null;
  queueReason: string | null;
}
/** Metadata on the report message the task posted into its source chat. */
export interface BackgroundTaskReportMeta {
  taskId: string;
  generation: number;
  status: string;
  title: string;
  errorCode: string | null;
  files: { fileId: string; name: string; url: string | null }[];
}
export type BackgroundTaskControl =
  | { action: "send"; message: string }
  | { action: "cancel" }
  | { action: "approval"; requestId: string; choice: string }
  | {
      action: "input";
      requestId: string;
      inputAction: "submit" | "cancel";
      answers: Record<string, string>;
    };

export interface SessionBoardResult {
  supported: boolean;
  reason?: string;
  methods: SessionBoardMethodMap;
  capabilities: { "board-widget-put-canvas-doc": boolean };
  snapshot: SessionBoardSnapshot | null;
  resolvedWidgetName?: string;
}
// Full agent detail for the 代理 page (see backend getAgent()).
export interface UnifiedAgentDetail {
  codexAutomationOwner?: boolean;
  id: string;
  name: string;
  model?: string;
  fallbacks?: string[];
  workspace?: string;
  managedWorkspace?: { path: string; exists: boolean };
  emoji?: string;
  provider?: string;
  runtime?: string;
  runtimeAccountId?: string;
  environmentKind?: "native-user" | "shoggoth-managed";
  sharedAgentCount?: number;
  profile?: string;
  isDefault?: boolean;
  protected?: boolean;
  archived?: boolean;
  lifecycleState?: UnifiedAgent["lifecycleState"];
  updatedAt?: number;
  files?: AgentFileMeta[];
  setupFiles?: AgentFileMeta[];
  definitionRevision?: number;
  backendId: string;
}

export interface AgentDefinitionRevision {
  revision: number;
  actor: string;
  reason: string | null;
  updatedAt: number;
  documents: Record<
    string,
    { kind: string; contentHash: string; byteLength: number; revision: number }
  >;
}
export interface AgentDefinitionState {
  supported: boolean;
  reason?: string;
  current: AgentDefinitionRevision;
  history: AgentDefinitionRevision[];
  historyHasMore?: boolean;
  files: Array<{ kind: string; name: string; readOnly: boolean }>;
}
export interface UserCognitionEntry {
  id: string;
  entryId: string;
  revision: number;
  content: string;
  facets: string[];
  scenes: string[];
  conflicts: string[];
  sources: number;
  sourceKinds: Array<"manual" | "conversation">;
  timezone: string | null;
  state: "current" | "scheduled" | "expired" | "disputed";
  occurredAt: number | null;
  lastConfirmedAt: number | null;
  from: string | null;
  until: string | null;
  exception: boolean;
  unresolved: boolean;
}
export type UserCognitionPage =
  | { supported: false }
  | {
      supported: true;
      access: "management" | "chat";
      revision: number;
      items: UserCognitionEntry[];
      nextCursor: number;
      hasMore: boolean;
      summary: Record<
        | "active"
        | "classified"
        | "insufficient"
        | "pending"
        | "paused"
        | "conflicts"
        | "excluded"
        | "merged",
        number
      >;
    };
export type UserCognitionEdit = { operationId: string; expectedRevision: number } & (
  | { action: "add"; content: string }
  | { action: "update"; id: string; content: string }
  | { action: "trim"; id: string; start: number; end: number }
  | { action: "delete"; id: string }
);

export interface AgentMemoryItem {
  id: string;
  profileId: string;
  scope: "user" | "agent" | "project" | "workspace";
  type: "semantic" | "episodic" | "procedural" | "project" | "temporary";
  content: string;
  sourceRefs: string[];
  confidence: number;
  sensitivity: "normal" | "private" | "restricted";
  status: "candidate" | "active" | "superseded" | "deleted";
  validFrom: number;
  validUntil: number | null;
  supersedes: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface AgentMemoryPage {
  supported: boolean;
  reason?: string;
  revision: number;
  items: AgentMemoryItem[];
  nextCursor: number;
  hasMore: boolean;
  recallPolicy?: {
    ready: boolean;
    revision: number | null;
    indexPending: boolean;
    code: string | null;
  };
  /** Facts other Agents shared; edit or forget one through its home Agent at homeRevision. */
  shared?: { items: AgentSharedMemoryItem[]; truncated: boolean };
}
export interface AgentMemoryUndoResult {
  revision: number;
  item: AgentMemoryItem;
  restored: AgentMemoryItem | null;
}
export interface AgentSharedMemoryItem {
  item: AgentMemoryItem;
  homeAgentId: string;
  homeAgentName: string;
  homeRevision: number;
}
export interface AgentMemoryExplanation {
  item: AgentMemoryItem;
  withdrawalReason?:
    | "forgotten"
    | "user_deleted"
    | "expired"
    | "legacy_unknown"
    | "unavailable"
    | null;
  evidence: {
    status:
      | "verified_quote"
      | "related_message"
      | "verified_origin"
      | "legacy_unverified"
      | "unavailable";
    origin?: "conversation" | "ui_create" | "ui_edit" | "import";
    reason?: string;
    memoryRevision?: number;
    sessionId?: string;
    eventId?: string;
    quote?: string | null;
    quoteStartUtf16?: number;
    quoteEndUtf16?: number;
    occurredAt?: number;
    importFile?: { name: string | null; sha256: string };
    importSpan?: { lineStart: number; lineEnd: number; excerpt: string | null };
  };
}
/** Status of the main Agent's one-time import of the user's Codex memories. */
export interface AgentMemoryImportStatus {
  supported: boolean;
  reason?: string | null;
  applicable?: boolean;
  state?: "idle" | "no_source" | "running" | "deferred" | "completed" | "abandoned" | "failed";
  sources?: { name: string; lines: number }[];
  chunks?: { total: number; done: number; skipped: number; pending: number };
  imported?: number;
  skipped?: number;
  modelCalls?: number;
  task?: {
    jobId: string | null;
    runId: string | null;
    attempts: number;
    maxAttempts: 2;
    retryAt?: number | null;
    reportRunId?: string | null;
  };
  updatedAt?: number | null;
  completedAt?: number | null;
}
/** A page of the Agent's existing task report; this does not attest a memory commit. */
export interface AgentMemoryImportReport {
  supported: boolean;
  applicable?: boolean;
  reason?: string;
  jobId?: string | null;
  runId?: string | null;
  attempt?: number | null;
  runStatus?: "completed" | "failed" | "canceled" | "interrupted" | "skipped" | null;
  finishedAt?: number | null;
  reportedOutcome?: "completed" | "failed" | null;
  reportHash?: string | null;
  text?: string;
  nextCursor?: number | null;
  hasMore?: boolean;
}
export interface AgentMemoryCandidate {
  id: string;
  profileId: string;
  content: string;
  scope: "user" | "project" | "workspace";
  sensitivity: "normal" | "private";
  source: {
    sessionId: string;
    eventId: string;
    runId: string;
    seq: number;
    contentHash: string;
    quoteHash: string;
    quoteStart: number;
    quoteLength: number;
    workspace: string | null;
  };
  status: "pending" | "accepted" | "rejected";
  createdAt: number;
  updatedAt: number;
  acceptedMemoryId: string | null;
}
export type MemoryPreference = {
  id: string;
  revision: string;
  workspace: string;
  content: string;
  count: number;
  evidence: Array<{ sessionId: string; eventId: string; day: string; quote: string }>;
};
export type PreferenceDecision = {
  id: string;
  operationId: string;
  expectedRevision: string;
} & (
  | { action: "ignore"; scope: null; content: null }
  | { action: "confirm"; scope: "workspace" | "user"; content: string }
);
export interface AgentMemoryCandidatePage {
  revision: number;
  items: AgentMemoryCandidate[];
  nextCursor: number | null;
  hasMore: boolean;
  usage: { day: string | null; calls: number; inputTokens: number; outputTokens: number };
}
export interface AgentMemoryCandidateReviewResult {
  revision: number;
  candidate: AgentMemoryCandidate;
  memoryItem?: AgentMemoryItem;
  memoryRevision?: number;
  viewStatus?: unknown;
}
export interface AgentMemoryCandidateBatchResult {
  revision: number;
  acceptedCandidateIds: string[];
  acceptedMemoryIds: string[];
  memoryRevision: number;
  viewStatus: unknown;
}
export interface AgentTranscriptSession {
  id: string;
  sessionKey: string;
  title: string | null;
  status: string;
  updatedAt: number;
  transcriptRevision: number;
  eventCount: number;
}
export interface AgentTranscriptSessionPage {
  supported: boolean;
  reason?: string;
  items: AgentTranscriptSession[];
  nextCursor: number;
  hasMore: boolean;
}
export interface AgentTranscriptEvent {
  id: string;
  runId: string | null;
  seq: number;
  kind: string;
  content: { text?: string; [key: string]: unknown };
  contextExcluded: boolean;
  occurredAt: number;
}
export interface AgentTranscriptEventPage {
  supported: boolean;
  reason?: string;
  revision: number;
  items: AgentTranscriptEvent[];
  nextCursor: number;
  hasMore: boolean;
}
export interface AgentToolPermission {
  name: string;
  domain: string;
  description: string;
  risk: "read" | "write" | "confirm" | "destructive";
  enabled: boolean;
  effect: "allow" | "deny";
}
export interface AgentToolsState {
  supported: boolean;
  reason?: string;
  registryRevision: string;
  revision: number;
  tools: AgentToolPermission[];
}
export interface ComputerUseSession {
  id: string;
  profileId: string;
  workRunId: string;
  allowedApplications: string[];
  status: "starting" | "ready" | "paused" | "closing" | "close_failed" | "closed" | "failed";
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  pauseReason: string | null;
}
export interface AgentComputerState {
  supported: boolean;
  reason?: string;
  available: boolean;
  driverVersion: string | null;
  contractVersion: string | null;
  permissions: { accessibility: boolean | null; screenRecording: boolean | null };
  sessions: ComputerUseSession[];
}
// Create/edit spec for POST/PUT /__api/agents.
export interface AgentInput {
  name?: string;
  model?: string;
  initialModel?: { runtimeAccountId: string; model: string; modelProviderRef?: string };
  /** 模型降级链（OpenClaw）。与 model 同属一个配置节点，后端整节点写。 */
  fallbacks?: string[];
  emoji?: string;
  avatar?: string;
  workspace?: string;
  cloneFromDefault?: boolean;
  noSkills?: boolean;
  /** Native create only: the connected CLI account that becomes the default runtime. */
  runtimeAccountId?: string;
  operationId?: string;
  expectedUpdatedAt?: number;
  createdAt?: number;
}

// Per-backend status for the 设置 page (see backend getStatus()).
export interface BackendDashboard {
  profile: string;
  port: number;
  baseUrl?: string;
  connected: boolean;
  version?: string;
}
export type VersionSource = "gateway" | "dashboard" | "cli" | "npm" | "pypi" | "github" | "desktop";
export interface BackendVersionDashboard {
  profile: string;
  port?: number;
  baseUrl?: string;
  connected: boolean;
  current?: string;
  latest?: string;
  updateAvailable?: boolean;
  currentSource?: VersionSource;
  latestSource?: VersionSource;
  error?: string;
}
export interface BackendVersionStatus {
  id: string;
  name: string;
  current?: string;
  latest?: string;
  /** null when the official updater offers commits without a target version. */
  updateTarget?: string | null;
  updateAvailable?: boolean;
  currentSource?: VersionSource;
  latestSource?: VersionSource;
  releaseNotesUrl?: string;
  error?: string;
  comparisonSupported?: boolean;
  dashboards?: BackendVersionDashboard[];
}

// 设置页「立即更新」状态（/__api/updates；形状对应 core/self-updater.js）。
export interface SelfUpdateRun {
  running: boolean;
  phase?:
    | "updating"
    | "finalizing"
    | "restart_pending"
    | "verifying"
    | "repair_required"
    | "capability_review_required"
    | "completed"
    | "failed";
  operation?: "update" | "repair" | "doctor" | "gateway_status";
  reason?: string;
  startedAt?: number;
  finishedAt?: number;
  exitCode?: number | null;
  ok?: boolean;
  error?: string;
  // 更新命令成功但收尾失败（服务重启/更新后健康检查没过）→ ok=false + 这里存原因。
  postUpdateError?: string;
  // 上次更新进行中 app 退出（落盘状态恢复时合成），结果未知。
  interrupted?: boolean;
  command?: string;
  logTail?: string;
  progressTail?: string;
  expectedVersion?: string;
  loadedVersion?: string;
  findings?: unknown[];
  pluginWarnings?: unknown[];
  pluginVersionDrift?: Array<{
    pluginId: string;
    installedVersion?: string;
    gatewayVersion?: string;
  }>;
  capabilityReviews?: Array<{ pluginId?: string; message?: string }>;
}
export interface BackendSelfUpdate {
  id: string;
  name: string;
  supported: boolean;
  reason?: string;
  actions?: Array<"update" | "repair">;
  status?: SelfUpdateRun;
}

export interface StandingGrant {
  backendId: string;
  grantId: string;
  mintedByApprovalId: string;
  agentId: string;
  cronJobId: string;
  cronJobName: string | null;
  createdAtMs: number;
  expiresAtMs: number | null;
  revokedAtMs: number | null;
  revokedBy: string | null;
  lastUsedAtMs: number | null;
  useCount: number;
}

export interface StandingGrantList {
  supported: boolean;
  reason?: string;
  grants: StandingGrant[];
}

export interface StandingGrantRevokeResult {
  supported: boolean;
  reason?: string;
  outcome?: "revoked" | "already-revoked" | "not-found";
}

// App config (设置 page) — mirrors app/core/config-store.js.
export interface HermesRemote {
  profile: string;
  baseUrl: string;
  token?: string;
}
export interface NotificationPrefs {
  chat: boolean;
  cron: boolean;
  task: boolean; // Kanban tasks and Inspiration
  proactive?: boolean;
}
export interface AppConfig {
  browserUse?: BrowserUseSettings;
  /** Read-only trusted desktop Host modes; Settings PUT cannot change them. */
  openclawPluginHostMode?: "existing" | "managed";
  hermesPluginHostMode?: "existing" | "managed";
  nativeConcurrency?: NativeConcurrencyConfig;
  /** Revisioned memory policy; update through its dedicated CAS endpoint. */
  nativeMemory?: NativeMemoryConfigProjection | null;
  nativeMemorySharing?: NativeMemorySharingProjection | null;
  runtimeFrameworkFlags?: RuntimeFrameworkFlags;
  gatewayUrl: string;
  /** Host-owned automatic discovery; editing the gateway address disables it. */
  gatewayAutoDiscover?: boolean;
  token: string;
  locale: string;
  theme: "system" | "light" | "dark";
  /** Dock + Finder icon (default "shoggoth-ip", the bundle's own icon). */
  appIcon?: "shoggoth-ip" | "shoggoth-logo";
  hermesMode: "local" | "remote";
  hermesRemotes: HermesRemote[];
  /** 退出 app 时保留本地 spawn 的 Hermes dashboard 进程，留给下次启动复用（默认 true）。 */
  hermesKeepAlive: boolean;
  stopBackendOnQuit?: boolean;
  /** 多 Agent 群聊入口开关（默认开）；关闭后群与历史保留。旧配置没有这个字段时视为开。 */
  groupChatEnabled?: boolean;
  /** Gate for admitting new cooperative requests; accepted executions retain their recovery identity. */
  groupRuntimeHosts?: GroupRuntimeHostConnection[];
  /** 设置页「断开连接」的后端 id 列表；registry 聚合/路由跳过它们。 */
  disabledBackends: string[];
  notifications: NotificationPrefs;
  notificationPolicy?: {
    suppressWhileFocused: boolean;
    quietHours: { start: string; end: string; timezone: string } | null;
  };
  // 首启引导完成/跳过的时间戳（epoch ms）；0 = 从未。SetupOverlay 仅在
  // setupCompletedAt===0 且 token==="" 时自动出现一次。
  setupCompletedAt: number;
}
export interface BrowserUseSettings {
  enabled: boolean;
  browser: "chrome";
  headless: boolean;
  isolated: boolean;
}
export interface BrowserUseState {
  available: boolean;
  reason: string | null;
  engineVersion: string | null;
  browser: BrowserUseSettings["browser"];
  sessions: Array<{
    id: string;
    profileId: string;
    workRunId: string;
    browser: BrowserUseSettings["browser"];
    headless: boolean;
    isolated: boolean;
    status: "starting" | "ready" | "closing" | "close_failed";
    expiresAt: number | null;
  }>;
}
export interface RuntimeContextUsage {
  runtimeSessionId: string;
  usedTokens: number | null;
  contextWindow: number | null;
  quality: "exact" | "estimated" | "unknown";
  source: "runtime_event" | "session_stats" | "estimate";
  observedAt: number;
}
/** Shoggoth's estimates from the immutable input snapshot of one reply. */
export interface ContextComposition {
  historyDelivered: boolean;
  toolExposure: "resident" | "all";
  rulesTokens: number;
  definitionTokens: number;
  toolTokens: number;
  memoryTokens: number;
  skillTokens: number;
  historyTokens: number;
  messageTokens: number;
  toolCount: number;
}
export interface ContextBreakdown {
  runId: string;
  snapshotId: string | null;
  composition: ContextComposition | null;
}
export interface ProductContextState {
  automatic: "enabled" | "unavailable" | "disabled";
  reason: "NO_TOOL_FREE_BINDING" | "FEATURE_DISABLED" | null;
  summaryBindingId: string | null;
  summaryRuntime: string | null;
  summaryModel: string | null;
  checkpointId: string | null;
  coveredThroughSeq: number;
  pendingRunId: string | null;
  lastError: string | null;
  measurement: "live" | "restored" | "missing" | "stale" | "unsupported";
  nativeAuto: "enabled" | "disabled" | "unknown";
  transfer: {
    state: "preparing" | "ready" | "accepted" | "unknown" | "failed";
    targetBindingId: string;
    model: string | null;
    sourceRevision: number;
    sourceSessionRevision: number;
    snapshotId: string | null;
    mode: "original" | "summary" | "partial" | "transport_summary";
    errorCode: string | null;
    updatedAt: number;
  } | null;
  budget: {
    tokens: number;
    source: "runtime" | "catalog" | "last_observed" | "model_spec" | "fallback";
    triggerTokens: number;
    retainedTokens: number;
  };
}

export interface RuntimeContextCapabilities {
  "context.usage.exact": boolean;
  "context.usage.estimated": boolean;
  "context.compact.native": boolean;
  "context.compact.auto": boolean;
}

export interface RuntimeFrameworkFlags {
  runtimeAdmissionV1: boolean;
  runtimeContextLifecycleV1: boolean;
  runtimeMultiBinding: boolean;
  runtimeConversationHandoff: boolean;
}
export interface NativeConcurrencyConfig {
  maxActive: number;
  startupConcurrency: number;
  revision: number;
}
export interface NativeCapacitySnapshot extends NativeConcurrencyConfig {
  enabled: boolean;
  active: number;
  queued: number;
  byReason: Array<{ reason: string; count: number }>;
}
export interface NativeCapacityUpdate {
  expectedRevision: number;
  maxActive: number;
  startupConcurrency: number;
  enabled: boolean;
}
export interface NativeMemorySearchConfig {
  enabled?: boolean;
  rememberAcrossConversations?: boolean;
  sources?: Array<"memory" | "sessions">;
  experimental?: { sessionMemory?: boolean };
  provider?: string;
  model?: string;
  fallback?: string;
  inputType?: string;
  queryInputType?: string;
  documentInputType?: string;
  remote?: { baseUrl?: string; headers?: Record<string, string>; batch?: { enabled?: boolean } };
  multimodal?: {
    enabled?: boolean;
    modalities?: Array<"image" | "audio" | "all">;
    maxFileBytes?: number;
  };
  /** Opaque Product provider owners; credentials never enter public memory settings. */
  providerRefs?: Record<string, string>;
  local?: { modelPath?: string };
  outputDimensionality?: number;
  extraPaths?: Array<string | { path: string; pattern?: string }>;
  cache?: { enabled?: boolean };
  store?: { fts?: { tokenizer?: "unicode61" | "trigram" } };
  query?: { maxResults?: number; minScore?: number };
}
export interface NativeMemoryExecutionConfig {
  model?: string;
}
export interface NativeMemoryDreamingConfig {
  enabled?: boolean;
  frequency?: string;
  timezone?: string;
  verboseLogging?: boolean;
  model?: string;
  storage?: { mode?: "inline" | "separate" | "both"; separateReports?: boolean };
  execution?: { defaults?: NativeMemoryExecutionConfig };
  phases?: {
    light?: {
      enabled?: boolean;
      lookbackDays?: number;
      limit?: number;
      dedupeSimilarity?: number;
      execution?: NativeMemoryExecutionConfig;
    };
    deep?: {
      enabled?: boolean;
      limit?: number;
      minScore?: number;
      minRecallCount?: number;
      minUniqueQueries?: number;
      recencyHalfLifeDays?: number;
      maxAgeDays?: number;
      maxPromotedSnippetTokens?: number;
      maxPriorEntryLossFraction?: number;
      execution?: NativeMemoryExecutionConfig;
    };
    rem?: {
      enabled?: boolean;
      lookbackDays?: number;
      limit?: number;
      minPatternStrength?: number;
      execution?: NativeMemoryExecutionConfig;
    };
  };
}
export interface NativeActiveMemoryConfig {
  enabled?: boolean;
  mode?: "always" | "off" | "escalate";
  agents?: string[];
  excludedAgents?: string[];
  model?: string;
  modelFallback?: string;
  thinking?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "adaptive" | "max";
  fastMode?: boolean | "auto";
  persistTranscripts?: boolean;
  transcriptDir?: string;
  allowedChatTypes?: Array<"direct">;
  toolsAllow?: Array<"memory_search" | "memory_get">;
  promptStyle?:
    | "balanced"
    | "strict"
    | "contextual"
    | "recall-heavy"
    | "precision-heavy"
    | "preference-only";
  promptOverride?: string;
  promptAppend?: string;
  timeoutMs?: number;
  setupGraceTimeoutMs?: number;
  maxSummaryChars?: number;
  cacheTtlMs?: number;
  circuitBreakerMaxTimeouts?: number;
  circuitBreakerCooldownMs?: number;
}
export interface NativeMemoryLocalProviderConfig {
  baseUrl: string;
  models: Array<{ id: string; name: string; params?: { modelPath?: string } }>;
  params?: { modelCacheDir?: string };
  localService: {
    command: string;
    args?: string[];
    cwd?: string;
    healthUrl?: string;
    readyTimeoutMs?: number;
    idleStopMs?: number;
  };
}
export type NativeMemoryTextModel =
  | { source: "agent-default" | "local" }
  | { source: "binding"; profileId: string; bindingId: string; model?: string };
export interface NativeMemorySettings {
  models?: { providers?: { "llama-cpp"?: NativeMemoryLocalProviderConfig } };
  memory?: {
    search?: NativeMemorySearchConfig;
    textModel?: NativeMemoryTextModel;
    temporal?: boolean;
    relations?: boolean;
  };
  agents?: {
    entries?: Record<
      string,
      {
        memory?: {
          search?: NativeMemorySearchConfig;
          textModel?: NativeMemoryTextModel;
          temporal?: boolean;
          relations?: boolean;
          quickCapture?: boolean;
          preferences?: boolean;
        };
        models?: Record<string, { alias?: string }>;
      }
    >;
    defaults?: {
      userTimezone?: string;
      models?: Record<string, { alias?: string }>;
      compaction?: {
        memoryFlush?: {
          enabled?: boolean;
          model?: string;
          softThresholdTokens?: number;
          forceFlushTranscriptBytes?: number | string;
        };
      };
    };
  };
  plugins?: {
    entries?: {
      "memory-core"?: { config?: { dreaming?: NativeMemoryDreamingConfig } };
      "active-memory"?: { enabled?: boolean; config?: NativeActiveMemoryConfig };
    };
  };
}
export interface NativeMemoryConfigProjection {
  revision: number;
  config: NativeMemorySettings;
}
export interface NativeMemorySharingSettings {
  enabled: boolean;
  excludedProfiles: string[];
}
export interface NativeMemorySharingProjection {
  revision: number;
  config: NativeMemorySharingSettings;
}
export interface NativeMemorySharingUpdate {
  expectedRevision: number;
  config: NativeMemorySharingSettings;
}
export interface NativeMemorySharingContext {
  owner: "shoggoth-memory-core" | "legacy";
  featureReady: boolean;
  effectiveEnabled: boolean;
  revision: number;
  agents: Array<{ profileId: string; agentId: string; name: string; participating: boolean }>;
}
export interface NativeMemoryContext {
  owner: "shoggoth-memory-core" | "legacy";
  textModelRoutes?: Array<{
    profileId: string;
    bindingId: string;
    name: string;
    runtime: string;
    accountName: string;
    defaultModel: string | null;
    supported: boolean;
  }>;
  agents: Array<{ profileId: string; agentId: string; name: string }>;
}
export type MemoryProviderOwnerScope =
  | { readonly kind: "global" }
  | { readonly kind: "profile"; readonly profileId: string };
export type MemoryProviderOwnerApi =
  | "openai-completions"
  | "openai-responses"
  | "google-generative-ai";
export interface MemoryProviderOwnerMetadata {
  readonly ownerRef: string;
  readonly label: string;
  readonly scope: MemoryProviderOwnerScope;
  readonly providerId: string;
  readonly api: MemoryProviderOwnerApi;
  readonly baseUrl: string;
  readonly revision: number;
  readonly status: "active" | "revoked";
  readonly hasCredential: boolean;
}
export interface MemoryProviderOwnerContext {
  readonly catalogRevision: number;
  readonly owners: readonly MemoryProviderOwnerMetadata[];
  readonly pendingOperations: ReadonlyArray<{
    readonly operationId: string;
    readonly ownerRef: string;
    readonly phase: "reserved" | "credential_ready" | "published" | "retired";
  }>;
}
export interface MemoryProviderOwnerReceipt {
  readonly operationId: string;
  readonly ownerRef: string;
  readonly catalogRevision: number;
  readonly ownerRevision: number;
  readonly status: "active" | "revoked" | "cancelled";
  readonly cleanupComplete: true;
  readonly phase: "completed" | "cancelled";
  readonly current: boolean;
}
type MemoryProviderOwnerSecret =
  | { secretAction: "set"; secret: string }
  | { secretAction: "preserve" | "clear" };
type MemoryProviderOwnerMutationBase = { operationId: string; expectedCatalogRevision: number };
export type MemoryProviderOwnerMutation = MemoryProviderOwnerMutationBase &
  (
    | ({
        action: "create";
        scope: MemoryProviderOwnerScope;
        providerId: string;
        api?: MemoryProviderOwnerApi;
        label: string;
        baseUrl: string;
        headers?: Record<string, string>;
      } & MemoryProviderOwnerSecret)
    | ({
        action: "update";
        ownerRef: string;
        expectedOwnerRevision: number;
        label: string;
        baseUrl: string;
        headers?: Record<string, string>;
      } & MemoryProviderOwnerSecret)
    | { action: "revoke"; ownerRef: string; expectedOwnerRevision: number }
  );
export interface NativeMemoryConfigUpdate {
  expectedRevision: number;
  config: NativeMemorySettings;
}
export interface ConnTestResult {
  ok: boolean;
  error?: string;
  /** S1 classifyAuthError 机器码(token_mismatch/unreachable/…),失败时给指引文案。 */
  reason?: string;
  info?: Record<string, unknown>;
}

export type BackendConnectionMode =
  | "gateway"
  | "managed-service"
  | "builtin-service"
  | "native-runtime";

export type BackendCronKind = "openclaw" | "hermes" | "native";
export type BackendKanbanKind = "workboard" | "hermes" | "native";

export interface BackendDescriptor {
  aliases?: readonly string[];
  id: string;
  name: string;
  connectionMode: BackendConnectionMode;
  disconnectable: boolean;
  agentLifecycle: {
    create: boolean;
    update: boolean;
    remove: boolean;
    archive: boolean;
    restore: boolean;
    readStates: boolean;
  };
  surfaces: {
    chat: boolean;
    durableChatStop?: boolean;
    structuredChatContinuation?: boolean;
    agents: boolean;
    agentReconnect?: boolean;
    models: boolean;
    skills: boolean;
    usage: boolean;
    oauth: boolean;
    oauthAccountQuota?: boolean;
    dashboardRuns: boolean;
    dashboardDesign?: boolean;
    conditionWatchActivity?: boolean;
    followUps?: boolean;
    nativeExtensions?: boolean;
    agentHarness: boolean;
    agentFiles?: boolean;
    nativeCapacity?: boolean;
    memoryPreferences?: boolean;
    nativeMemoryConfig?: boolean;
    nativeMemorySharingConfig?: boolean;
    runtimeBindings?: boolean;
    runtimeStatus?: boolean;
    sessionRuntimeSwitch?: boolean;
    runtimeUsage?: boolean;
    cron: null | { kind: BackendCronKind };
    kanban: null | { kind: BackendKanbanKind };
  };
}

export interface RuntimeFeatures {
  attachments: ("image" | "pdf" | "file")[];
  resume: "supported" | "unsupported" | "unverified";
  compact: "supported" | "unsupported" | "unverified";
  steer: "supported" | "unsupported" | "unverified";
}

export interface RuntimeStatus {
  versionManagement?: boolean;
  /** Extension inventory has Binding controls, without a separate installer or login action. */
  toggleable?: boolean;
  authentication?: "authenticated" | "unauthenticated" | "unverified";
  availabilityCode?: string | null;
  backendId: string;
  runtime: string;
  name: string;
  runtimeAccountId: string;
  enabled: boolean;
  releaseEnabled: boolean;
  installation: "available" | "unavailable" | "unknown";
  /** Its sign-in installs the runtime when it is missing (Antigravity). */
  installsOnSignIn?: boolean;
  serviceConnected: boolean;
  readiness?: "ready" | "auth-required" | "unverified" | "incompatible";
  features?: RuntimeFeatures | null;
}

export interface RuntimeCliVersion {
  current: string | null;
  latest: string | null;
  source: "npm" | "pnpm" | "bun" | "brew" | "vendor" | "acp" | "unknown";
  state:
    | "unchecked"
    | "current"
    | "ahead"
    | "available"
    | "manual"
    | "check-failed"
    | "unknown"
    | "missing"
    | "updating";
  offer: string | null;
}

/** Read through the desktop bridge because executable locations may contain user paths. */
export interface RuntimeCliLocation {
  backendId: string;
  runtimeAccountId: string;
  path: string;
  source: "path" | "user-bin" | "system-bin" | "vendor-bin" | "explicit";
  confirmed: boolean;
}

export type ServiceRecoveryCode = "SERVICE_RECOVERY_REQUIRED";

export interface BackendStatus {
  id: string;
  name: string;
  connected: boolean;
  /** 用户在设置页显式断开（config.disabledBackends）；卡片渲染「重新连接」。 */
  disabled?: boolean;
  info: {
    gatewayUrl?: string;
    hasIdentity?: boolean;
    cronJobs?: number;
    agents?: number;
    profiles?: number;
    mode?: string;
    connectionMode?: BackendConnectionMode;
    dashboards?: BackendDashboard[];
    error?: string;
    /** Confirmed durable-state fault; transient disconnects never supply this code. */
    recoveryCode?: ServiceRecoveryCode;
    /** S1 classifyAuthError 机器码,未连接时才有。 */
    reason?: string;
    /** 后端 start() 进行中（spawn→ready 窗口），UI 按「检测中」渲染。 */
    starting?: boolean;
    /** 当前确实可服务聊天的 agent；Hermes 按 profile dashboard 精确投影。 */
    readyAgentIds?: string[];
    /** Unready Agents eligible for individual reconnect. */
    reconnectableAgentIds?: string[];
    /** Agents whose startup or reconnect is in progress. */
    connectingAgentIds?: string[];
    /** Short diagnostic codes only. Never raw backend errors or process output. */
    agentConnectionErrors?: Record<string, string>;
  };
}

/** GET /__api/host/openclaw —— 首启梯子的本机侦察(只报存在性,绝不含 token 值)。 */
export interface OpenclawHostInfo {
  binPath: string | null;
  version: string | null;
  gatewayRunning: boolean;
  /** 本机网关真实监听地址(gateway status 探出;端口随版本漂移,R125)。 */
  localGatewayUrl: string | null;
  localGatewayRunning: boolean;
  configExists: boolean;
  localTokenReadable: boolean;
  identityExists: boolean;
}

/** POST /__api/host/openclaw/start —— 代跑 openclaw daemon start|install 的结果。 */
export interface GatewayStartResult {
  ok: boolean;
  code: number | null;
  output: string;
}

/** GET /__api/discovery/openclaw —— 局域网 mDNS 浏览到的 OpenClaw 网关。 */
export interface DiscoveredGateway {
  name: string;
  host: string;
  port: number;
  url: string;
}

/** GET/PUT /__api/discovery/state —— LAN 发现开关(managed=false:无白名单,默认开,只读)。 */
export interface LanDiscoveryState {
  supported: boolean;
  enabled?: boolean;
  managed?: boolean;
  error?: string;
}

// ---- dashboard 总览（GET /__api/dashboard）----

/** 每后端能力型 section 的统一包裹（对齐 BackendCliUsage 惯例）。 */
export interface DashboardBackendSection<T> {
  backend: string;
  supported: boolean;
  /** "unsupported" | "unavailable" | "remote" | "error" —— 前端映射文案。 */
  reason?: string;
  partial?: boolean;
  items: T[];
}

export interface DashboardRunEntry {
  scheduleRecovery?: CronScheduleRecovery;
  systemManaged?: boolean;
  deliveryTarget?: "group";
  groupChat?: CronGroupChat;
  outputDisposition?: "pending" | "deliver" | "silent";
  backendId: string;
  /** 统一 id "<prefix>:<localId>"，可直接深链 /cron?job=。 */
  jobId: string;
  jobName?: string;
  agentId?: string;
  startedAt?: number | null;
  finishedAt?: number | null;
  status?: string;
  completionStatus?: CronCompletionStatus;
  error?: string;
  errorReason?: CronErrorReason;
  /** 投递摘要正文（feed 主体）；Hermes 合成行无此字段。 */
  summary?: string;
  durationMs?: number;
  deliveryStatus?: CronDeliveryStatus | string;
  deliveryError?: string;
  deliverySuppressionReason?: string;
  failureNotificationDelivery?: CronFailureNotificationDelivery;
  model?: string;
  sessionKey?: string;
  runId?: string;
  /** Backend-proven alternative execution IDs, scoped to this backend and job. */
  runIdAliases?: string[];
  /** true = 由 job 末次状态合成（无 per-run 记录），弹窗据此隐藏「查看全文」。 */
  synthesized?: boolean;
}

export interface DashboardRunningItem {
  id: string;
  chatVisible?: boolean;
  backendId?: string;
  title?: string;
  kind?: string;
  runtime?: string;
  status?: string;
  agentId?: string;
  sessionKey?: string;
  runId?: string;
  createdAt?: number;
  startedAt?: number;
  progressSummary?: string;
  waitingRequestId?: string | null;
}

export interface InteractiveOptionV1 {
  value: string;
  label: string;
  description: string;
}

export interface InteractiveFieldV1 {
  id: string;
  type: "text" | "choice" | "choice_or_text";
  label: string;
  description: string;
  required: boolean;
  secret: boolean;
  options: InteractiveOptionV1[];
}

export type InteractiveApprovalChoice =
  | "once"
  | "session"
  | "deny"
  | "cancel"
  | `runtime:${number}`;

export interface InteractiveApprovalOption {
  choice: InteractiveApprovalChoice;
  label: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
  scope?: "tool" | "server" | "session_files" | "all_operations";
}

export interface InteractiveRequestV1 {
  version: 1;
  requestId: string;
  runId: string;
  kind: "runtime_approval" | "mcp_permission" | "product_confirmation" | "user_input";
  title: string;
  message: string;
  fields: InteractiveFieldV1[];
  approvalChoices: InteractiveApprovalChoice[];
  approvalOptions?: InteractiveApprovalOption[];
  approvalDetails?: {
    kind?: "command" | "file_change" | "permissions";
    toolName?: string;
    serverName?: string;
    command?: string;
    cwd?: string;
    grantRoot?: string;
    input?: string;
    permissions?: string;
    /** JSON of Codex's parsed command actions: [{ type: "read" | "listFiles" | "search" | "unknown", path?, query? }]. */
    actions?: string;
    /** Host a command needs network access to. */
    networkHost?: string;
  };
  expiresAt: number | null;
}

export interface OpenClawQuestionOption {
  label: string;
  description?: string;
}

export interface OpenClawQuestionSecretStoreBinding {
  name: string;
  kind: "secret" | "env";
  allowedHosts?: string[];
  reason?: string;
}

export interface OpenClawQuestionSecretStoreExisting {
  updatedAtMs: number;
  updatedBy?: string;
}

export interface OpenClawQuestion {
  questionId: string;
  header: string;
  question: string;
  options: OpenClawQuestionOption[];
  multiSelect?: boolean;
  isOther?: boolean;
  isSecret?: boolean;
  secretStore?: OpenClawQuestionSecretStoreBinding;
  secretStoreExisting?: OpenClawQuestionSecretStoreExisting;
}

export interface OpenClawQuestionAnswers {
  answers: Record<string, string[]>;
}

export type OpenClawQuestionStatus = "pending" | "answered" | "cancelled" | "expired";

export interface OpenClawQuestionRecord {
  id: string;
  questions: OpenClawQuestion[];
  agentId?: string;
  sessionKey?: string;
  runId?: string;
  createdAtMs: number;
  expiresAtMs: number;
  status: OpenClawQuestionStatus;
  answers?: OpenClawQuestionAnswers;
  resolvedBy?: string;
}

// ChatPromptCard receives a tagged projection so it can coexist with the
// legacy Hermes `chat.respond` prompt without guessing from backend ids.
export interface OpenClawQuestionPromptEntry extends OpenClawQuestionRecord {
  kind: "openclaw_question";
  requestId?: string;
}

export type OpenClawQuestionResolvedEvent =
  | { id: string; status: "answered"; answers: OpenClawQuestionAnswers }
  | { id: string; status: "cancelled" | "expired" };

export type OpenClawProgressCardStepStatus = "pending" | "in_progress" | "completed";

export interface OpenClawProgressCardStep {
  step: string;
  status: OpenClawProgressCardStepStatus;
}

export interface OpenClawProgressCard {
  sessionKey: string;
  revision: number;
  updatedAt: number;
  markdown?: string;
  steps?: OpenClawProgressCardStep[];
}

export interface OpenClawProgressCardChangedEvent {
  sessionKey: string;
  revision: number | null;
}

export interface DashboardApprovalItem {
  id: string;
  backendId?: string;
  kind?: "approval" | "input" | string;
  runId?: string;
  requestId?: string;
  commandPreview?: string;
  commandText?: string;
  message?: string;
  questions?: InteractiveFieldV1[];
  interactiveRequest?: InteractiveRequestV1;
  interactionInvalid?: boolean;
  source?: string;
  agentId?: string;
  allowedDecisions?: string[];
  createdAtMs?: number;
  expiresAtMs?: number;
}

export interface ShoggothServiceProductStatus {
  healthy: boolean;
  recoveryCode?: ServiceRecoveryCode;
  protocolVersion?: number;
  serviceVersion?: string;
  startedAt?: number;
  domainAvailability: Record<string, boolean>;
  pendingCommandsLocked: boolean;
  mcpCredentialsLocked: boolean;
}

export interface ShoggothBackgroundStatus {
  supported: boolean;
  reason?: "unsupported-platform" | "unstable-install-location" | "status-unavailable";
  installed?: boolean;
  enabled?: boolean;
  loaded?: boolean;
  needsRepair?: boolean;
}

export interface ShoggothProductStatus {
  service: ShoggothServiceProductStatus;
  background: ShoggothBackgroundStatus;
}

export interface ShoggothStopImpact {
  availability: "available" | "unavailable";
  revision: string;
  totalCount: number | null;
  runs: Array<{
    runId: string;
    source: "chat" | "kanban" | "cron" | "inspiration" | "compaction" | "proactive" | "watch";
    status: "starting" | "running" | "waiting_approval" | "waiting_input";
    agentName: string | null;
    title: string | null;
  }>;
}

export interface RuntimeAccountAdmissionSummary {
  generation: number;
  active: number;
  maxActive: number;
  mutationActive: boolean;
  backoffUntil: number | null;
}

export interface RuntimeAccountStorage {
  runtimeAccountId: string;
  scope: "native-system" | "managed-account";
  available: boolean;
  bytes: number;
  files: number;
  dirs: number;
  symlinks: number;
  incomplete: boolean;
  limitReason: "bytes" | "depth" | "duration" | "entries" | null;
}

export interface RuntimeAccountSummary {
  id: string;
  runtime: string;
  kind: "native-user" | "shoggoth-managed";
  installationKind: "system" | "bundled";
  homeKind: "system-default" | "managed-shared";
  isDefault: boolean;
  sharedAgentCount: number;
  admission: RuntimeAccountAdmissionSummary;
}

export interface AgentRuntimeBinding {
  id: string;
  profileId: string;
  runtime: string;
  runtimeProfileId: string;
  runtimeAccountId: string;
  label: string | null;
  enabled: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
  /** Optional Agent-specific model for this CLI binding. */
  defaultModel?: string;
}
export interface AgentRuntimeBindingsSnapshot {
  checkpointBindingIds?: string[];
  bindings: AgentRuntimeBinding[];
  defaultBindingId: string;
  revision: number;
  canAdd: boolean;
  availability?: Array<{
    bindingId: string;
    available: boolean;
    reason:
      | "runtime-unavailable"
      | "runtime-disabled"
      | "runtime-not-installed"
      | "runtime-incompatible"
      | null;
  }>;
}
export type AgentRuntimeBindingSpec = Pick<AgentRuntimeBinding, "runtime" | "runtimeAccountId"> &
  Partial<Pick<AgentRuntimeBinding, "label" | "enabled">>;
export type AgentRuntimeBindingPatch = Partial<
  Pick<AgentRuntimeBinding, "label" | "enabled" | "runtimeAccountId">
>;
export interface AgentRuntimeBindingMutation extends AgentRuntimeBindingsSnapshot {
  binding: AgentRuntimeBinding | null;
}
export type SessionMemoryStatus =
  | { supported: false }
  | {
      supported: true;
      phase:
        | "disabled"
        | "idle"
        | "preparing"
        | "recalling"
        | "cleaning"
        | "complete"
        | "stale"
        | "recovery_pending";
      outcome:
        | "ok"
        | "empty"
        | "failed"
        | "no_relevant_memory"
        | "timeout"
        | "timeout_partial"
        | "unavailable"
        | null;
      updatedAt: number | null;
      statusLines: string[];
      traceLines: string[];
    };
export interface SessionRuntimeSnapshot {
  sessionKey: string;
  revision: number;
  bindingId: string;
  runtime: string;
  model: string | null;
  /** Source of the selected model when the Binding offers several (absent = Agent default). */
  modelProviderRef?: string;
  contextUsage: RuntimeContextUsage | null;
  candidates: Array<{
    bindingId: string;
    support: { supported: true } | { supported: false; code: string };
    adjustments: { clearModelOverride: boolean; permissionMode: string | null };
  }>;
  canSwitch: boolean;
}

export interface SessionRuntimeModel extends UnifiedModel {
  bindingId: string;
  inputTokenLimit?: number;
  runtime: string;
  runtimeName: string;
  isDefault: boolean;
  /** Opaque source of this choice when the Binding offers several; echoed on selection. */
  modelProviderRef?: string;
}
export interface SessionRuntimeModels {
  selection: SessionRuntimeSnapshot;
  defaultRuntime?: string;
  models: SessionRuntimeModel[];
  runtimes: Array<{
    runtime: string;
    bindingId?: string;
    name: string;
    available: boolean;
    unavailableSource?: string;
    capabilities: ChatCapabilities;
  }>;
  capabilities: ChatCapabilities;
}

export interface AgentDefaultModelSelection {
  bindingId: string;
  model: string | null;
  revision: number;
  /** Absolute source within the built-in Harness. */
  modelProviderRef?: string;
}
export interface AgentDefaultModels {
  selection: AgentDefaultModelSelection;
  models: SessionRuntimeModel[];
  runtimes: SessionRuntimeModels["runtimes"];
}

export type AgentCreationModel = UnifiedModel &
  Partial<
    Pick<SessionRuntimeModel, "bindingId" | "modelProviderRef" | "runtime" | "runtimeName">
  > & { runtimeAccountId?: string };
export interface AgentCreationModels {
  models: AgentCreationModel[];
  runtimes: AgentDefaultModels["runtimes"];
}

export interface RuntimeAccountCardSnapshot extends RuntimeAccountSummary {
  storage: RuntimeAccountStorage;
}

export interface RuntimeAccountSnapshot {
  accounts: RuntimeAccountCardSnapshot[];
}

export interface RuntimeAccountDetail {
  account: RuntimeAccountSummary;
  storage: RuntimeAccountStorage;
}

export interface RuntimeAccountAuth {
  authSource?: "native-codex";
  account: null | {
    type: "chatgpt" | "apiKey" | "amazonBedrock";
    planType?: string;
    usesCodexManagedCredentials?: boolean;
  };
  requiresOpenaiAuth: boolean;
  login: null | {
    requestId: string;
    mode: "browser" | "deviceCode";
    status: string;
    updatedAt: number;
    errorCode: string | null;
  };
}

/** Renderer-safe provider projection; storage references and request headers never cross this boundary. */
export interface ShoggothProviderSummary {
  authSource?: "native-codex";
  id: string;
  kind: string;
  displayName: string;
  baseUrlHost?: string;
  /** Custom Responses API root, exposed only when the URL contains no auth/query/fragment. */
  baseUrl?: string;
  authState: "authenticated" | "configured" | "missing" | "not_required" | string;
  defaultModel?: string;
  validationStatus?: "unverified" | "protocol_valid" | "agent_compatible" | "invalid" | string;
}

export interface ShoggothProviderSnapshot {
  profile: null | {
    id: string;
    name: string;
    isDefault: boolean;
    configuredProviderId: string | null;
    defaultModel: string | null;
    ready: boolean;
  };
  providers: ShoggothProviderSummary[];
}

export interface ShoggothChatGptModel {
  id: string;
  displayName: string;
  description: string;
  isDefault: boolean;
}

export interface ShoggothChatGptModels {
  models: ShoggothChatGptModel[];
}

export interface ShoggothProviderConfiguration {
  profileId: string | null;
  operationId: string;
  createdAt: number;
  secret: string | null;
  provider: {
    id: string;
    kind:
      | "openai-api-key"
      | "openrouter"
      | "ollama"
      | "lmstudio"
      | "custom-responses"
      | "amazon-bedrock";
    name: string;
    model: string;
    baseUrl: string | null;
    awsRegion: string | null;
    awsProfile: string | null;
  };
}

export interface ShoggothProviderConfigurationResult {
  profile: NonNullable<ShoggothProviderSnapshot["profile"]>;
  provider: ShoggothProviderSummary;
}

export interface ShoggothRunEvent {
  seq: number;
  type: string;
  text?: string;
  delta?: string;
  phase?: string;
  segmentId?: string;
  toolCallId?: string;
  plan?: Array<{ content: string; status?: string }>;
  status?: string;
  error?: string;
  requestId?: string;
  message?: string;
  summary?: string;
  tool?: {
    kind?: string;
    name?: string;
    status?: string;
    errorCode?: string;
    success?: boolean;
    exitCode?: number;
    isError?: boolean;
    displayArgs?: Record<string, unknown>;
    resultSummary?: string;
    durationMs?: number;
  };
}

export interface BackendRunDetail {
  id: string;
  backendId: string;
  runId: string;
  source: string;
  title?: string;
  runtime?: string;
  status: string;
  agentId?: string;
  createdAt?: number;
  startedAt?: number;
  finishedAt?: number;
  summary?: string;
  error?: string;
  retryOf?: string;
  events: ShoggothRunEvent[];
  artifacts: Array<{ id: string; name: string; kind: string; url?: string }>;
}

/** @deprecated Use BackendRunDetail. */
export type ShoggothRunDetail = BackendRunDetail;

export interface DashboardArtifactItem {
  /** 绝对路径：Finder reveal（/__api/cli/reveal）与 /__media 缩略图直接用。 */
  path: string;
  fileId?: string;
  missing?: boolean;
  name: string;
  /** "workspace" | "media/outbound" | "agents/<id>" | "session-reference" */
  area: string;
  agentId?: string;
  agentName?: string;
  size?: number;
  mtimeMs: number;
  ext?: string;
  kind: "doc" | "image" | "data" | "other";
}

export interface AgentArtifactsResult {
  supported: boolean;
  reason?: string;
  partial?: boolean;
  total?: number;
  items: DashboardArtifactItem[];
}

export interface AgentManagedFile {
  fileId: string;
  profileId: string;
  name: string;
  mimeType: string | null;
  sizeBytes: number;
  sha256: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  status: "available" | "missing" | "deleted";
  source: {
    kind: "import" | "chat" | "cron" | "kanban" | "inspiration";
    runId: string | null;
    sourceId: string | null;
    sessionKey: string | null;
  };
}

export interface AgentManagedFilesPage {
  items: AgentManagedFile[];
  nextCursor: number | null;
}

export interface DashboardGroupArtifact {
  attachment: InspirationAttachment;
  groupId: string;
  groupName: string;
  messageSeq: number;
  backendId: string;
  agentId: string;
  agentName: string;
  /** 群消息的发布时间；不使用媒体缓存文件的修改时间。 */
  createdAt: number;
}

export interface DashboardGroupArtifacts {
  supported: boolean;
  reason?: string;
  partial?: boolean;
  truncated?: boolean;
  items: DashboardGroupArtifact[];
}

export interface DashboardUsageEntry {
  backend: string;
  availability?: "complete" | "partial" | "unavailable";
  yesterdayComplete?: boolean;
  /** 缺失今日数据不能解释为零用量。 */
  today?: UsageDailyPoint;
  yesterday?: UsageDailyPoint;
  error?: string;
}

/** 单来源降级（活动流非阻塞提示）：unsupported 不出现（本来就不支持≠降级）。 */
export interface DashboardDegradedSource {
  backend: string;
  source: "cron" | "kanban" | "health" | string;
  reason: "unavailable" | "remote" | "error" | "truncated" | "latest-only" | string;
}

export type DashboardActivitySeverity = "success" | "error" | "warning" | "info";

interface DashboardActivityBase {
  /** 稳定 ID（跨轮询/分页去重键）。 */
  id: string;
  backendId: string;
  occurredAt: number;
  severity: DashboardActivitySeverity;
  title: string;
  summary?: string;
  agentId?: string;
}

export interface DashboardActivityCron extends DashboardActivityBase {
  kind: "cron";
  /** 原运行行完整携带（Run 弹窗直接复用）。 */
  run: DashboardRunEntry;
}

export interface DashboardActivityKanban extends DashboardActivityBase {
  kind: "kanban";
  kanban: {
    taskId: string;
    board?: string;
    /** 规整后的动作码（created/started/moved/completed/failed/blocked/archived/restored/deleted），文案在 i18n。 */
    action: string;
    fromStatus?: string;
    toStatus?: string;
  };
}

export interface DashboardActivityHealth extends DashboardActivityBase {
  kind: "health";
  health: {
    targetType: string;
    targetId: string;
    state: "connected" | "disconnected";
    /** 应用关闭期间发生、启动后才检测到（不伪造发生时间）。 */
    detectedAfterRestart?: boolean;
  };
}

export interface DashboardActivityInspiration extends DashboardActivityBase {
  kind: "inspiration";
  inspiration: { ideaId: string; runId: string; status: Exclude<InspirationStatus, "saved"> };
}

export interface DashboardActivityWatchHit extends DashboardActivityBase {
  kind: "condition_watch";
  summary: string;
  sources?: WatchMessageDetails["sources"];
  /** 通知送达的位置；chat 的 sessionKey 已是聊天页可直接打开的 agent:<id>:<key>。 */
  conversation?:
    | { kind: "chat"; sessionKey: string }
    | { kind: "group"; groupId: string; ownerScope: string };
}

export type DashboardActivityEntry =
  | DashboardActivityCron
  | DashboardActivityWatchHit
  | DashboardActivityKanban
  | DashboardActivityInspiration
  | DashboardActivityHealth;

export interface DashboardActivityPage {
  items: DashboardActivityEntry[];
  nextCursor?: string;
  hasMore: boolean;
  degradedSources: DashboardDegradedSource[];
  /** /activities 响应携带；首屏嵌在 summary 里时以 summary.sinceMs 为准。 */
  sinceMs?: number;
  generatedAt?: number;
}

export interface DashboardRunStatsBucket {
  ok: number;
  error: number;
  skipped: number;
  other: number;
  total: number;
}

/** 当天全量 cron 成败计数（KPI 口径，消除 runsLimit 截断低估）。 */
export interface DashboardRunStats {
  total: DashboardRunStatsBucket;
  byBackend: Array<{ backend: string } & DashboardRunStatsBucket>;
}

export interface DashboardTaskStats {
  total: { ok: number; error: number };
  byKind: Record<"cron" | "kanban" | "inspiration", { ok: number; error: number }> & {
    condition_watch?: { ok: number; error: number };
  };
  byAgent: Array<{ backendId: string; agentId: string; ok: number; error: number }>;
  complete: boolean;
}

export interface DashboardSummary {
  generatedAt: number;
  /** 服务端实际使用的「今日 0 点」（本地时区），UI 与 smoke 都以它为准。 */
  sinceMs: number;
  status: BackendStatus[];
  /** 已跨后端合并、startedAt 降序、截断到 runsLimit。 */
  runs: DashboardRunEntry[];
  running: DashboardBackendSection<DashboardRunningItem>[];
  approvals: DashboardBackendSection<DashboardApprovalItem>[];
  artifacts: DashboardBackendSection<DashboardArtifactItem>[];
  groupArtifacts?: DashboardGroupArtifacts;
  usage: DashboardUsageEntry[];
  /** 统一活动流首屏（默认筛选第一页）；活动层失败时缺省（summary 本身照常）。 */
  activityPage?: DashboardActivityPage;
  runStats?: DashboardRunStats;
  taskStats?: DashboardTaskStats;
}

export type DashboardLiveWork = Pick<DashboardSummary, "generatedAt" | "running" | "approvals">;

export interface DashboardSectionScope {
  generatedAt: number;
  sinceMs: number;
  status: Array<Pick<BackendStatus, "id" | "name" | "disabled">>;
}

export type DashboardSections = {
  activity: DashboardSectionScope &
    Pick<DashboardSummary, "runs" | "activityPage" | "runStats" | "taskStats">;
  usage: DashboardSectionScope &
    Pick<DashboardSummary, "usage"> & {
      trends?: Array<Pick<UsageSeries, "daily"> & { incompleteCost?: boolean }>;
    };
  artifacts: DashboardSectionScope & Pick<DashboardSummary, "artifacts" | "groupArtifacts">;
};

export type DashboardSnapshot = Omit<DashboardSummary, "status"> & DashboardSectionScope;

export interface DashboardDesignRequest {
  agentId: string;
  request: string;
  current: object | null;
  history: Array<{ request: string; reply: string }>;
  language: string;
}

export type InspirationStatus =
  | "saved"
  | "queued"
  | "starting"
  | "running"
  | "waiting_input"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "canceled"
  | "interrupted"
  | "skipped"
  | "unknown";
export type InspirationFilter = "all" | "saved" | "active" | "result" | "favorite" | "archived";
export interface InspirationExecution {
  id: string;
  ideaId: string;
  runId: string;
  profileId: string | null;
  agentId: string;
  backendId: string;
  workspace: string | null;
  sessionKey: string | null;
  sessionHref?: string | null;
  ideaRevision: number;
  createdAt: number;
  retryOf: string | null;
  status: InspirationStatus;
  resultSummary: string | null;
  errorCode: string | null;
  finishedAt: number | null;
  /** What the user asked for in this round; present on an idea's execution history. */
  instruction?: string | null;
  /** The Service can continue this native product conversation in the same workspace. */
  reusableSession?: boolean;
  attention: {
    request: InteractiveRequestV1;
    active: boolean;
    occurredAt: number;
    command?: string | null;
    cwd?: string | null;
    details?: string | null;
  } | null;
}
export interface InspirationAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  local?: true;
  /** UTF-16 position in the note body; omitted on legacy attachments. */
  textOffset?: number;
}
export interface InspirationIdea {
  id: string;
  body: string;
  title: string | null;
  revision: number;
  favorite: boolean;
  paperTone?: number;
  chatRecallHidden?: true;
  attachments?: InspirationAttachment[];
  archivedAt: number | null;
  acceptedAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** The chosen reply. Older notes may have only acceptedAt. */
  acceptedRunId?: string;
  restoredAt?: number;
  status: InspirationStatus;
  latestExecution: InspirationExecution | null;
  /** Every round of this idea and the agents that ran them, in first-use order. */
  rounds?: { count: number; agents: Array<{ backendId: string; agentId: string }> };
}
export interface InspirationPageResult {
  items: InspirationIdea[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
}
export interface InspirationExecutionsResult {
  executions: InspirationExecution[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
}
export interface InspirationAgent {
  id: string;
  name: string;
  backendId: string;
  backendName: string;
  capabilities: {
    execute: boolean;
    session: boolean;
    respond: boolean;
    cancel: boolean;
    reason: string | null;
  };
}
export interface InspirationDockAgent extends InspirationAgent {
  executionCount: number;
}
export type InspirationPatch = Partial<{
  body: string;
  title: string | null;
  favorite: boolean;
  archived: boolean;
  accepted: boolean;
  acceptedRunId: string | null;
  attachments: InspirationAttachment[];
  chatRecallHidden: boolean;
}>;
export interface InspirationGrowthSettings {
  revision: number;
  enabled: boolean;
  executors: Array<{ agentId: string; backendId: string }>;
}
export interface InspirationGrowthResult {
  settings: InspirationGrowthSettings;
  failures: Array<{
    ideaId: string;
    title: string;
    runId: string | null;
    attempts: number;
    errorCode: string;
  }>;
  errorCode: string | null;
}
export interface InspirationStartInput {
  operationId: string;
  expectedRevision: number;
  agentId: string;
  backendId: string;
  instruction: string;
  workspace: string | null;
  modelSelection?: InspirationModelSelection;
}
export type InspirationModelSelection =
  | { model: string; bindingId: string; modelProviderRef?: string }
  | { model: string; provider: string | null };
export interface InspirationModels {
  defaultModel: string | null;
  defaultBindingId?: string;
  defaultProvider?: string;
  models: Array<
    | SessionRuntimeModel
    | (Pick<UnifiedModel, "id" | "name" | "available" | "pricing" | "reasoning"> & {
        provider: string | null;
      })
  >;
  runtimes?: SessionRuntimeModels["runtimes"];
}
export interface RuntimeSelectionPolicy {
  version: 1;
  revision: number;
  mode: "fixed" | "preferred" | "auto";
  allowedBindingIds: string[];
  preferredBindingIds: string[];
  affinity: boolean;
  weights: Record<string, number>;
  compactionBindingId: string | null;
}

// ---- 多 Agent 群聊（/__api/group-chats；事件 group.changed 走 /__chatws）----
export type GroupChatStatus = "active" | "archived" | "deleting" | "deleted";
export interface GroupChatSendLookup {
  status: "found" | "not_found" | "unknown";
  ownerScope: string;
  groupId: string;
  clientMessageId: string;
  payloadMatches: boolean | null;
  payloadDigest?: string;
  message: GroupChatMessage | null;
  discussionId: string | null;
  reason?: string;
}

export interface GroupRuntimeHostConnection {
  id: string;
  backendId: "hermes" | "openclaw";
  agentId: string;
  baseUrl: string;
  hostId: string;
  token: string;
}
export interface GroupRuntimeHostMember {
  peerId: string;
  backendId: string;
  agentId: string;
  name: string;
  connected: boolean;
  groupTools: boolean;
}

export interface GroupChat {
  /** 群主：没有 @ 的消息先交给它。离线时由名单里下一位可用成员代答（见 GroupChatView.currentOwnerId）。 */
  ownerMemberId: string | null;
  policyVersion?: number;
  id: string;
  name: string;
  purpose: string;
  status: GroupChatStatus;
  createdAt: number;
  updatedAt: number;
  metadataRevision: number;
  rosterRevision: number;
  directoryRevision: number;
  controlEpoch: number;
  lastSeq: number;
  messageRevision?: number;
}

/** 群聊运行诊断：只有计数与版本，不含消息正文。 */
export interface GroupChatDiagnostics {
  enabled: boolean;
  schemaVersion: number;
  driverFence: number;
  driverRunning: boolean;
  groups: Record<string, number>;
  rounds: Record<string, number>;
  turns: Record<string, number>;
  externalTurns: number;
  messages: number;
  internalSessions: number;
}

export interface GroupParticipantCapabilities {
  protocolVersion: number;
  collaborationActions: boolean;
  collaborationSupport: boolean;
  collaborationBootstrap: boolean;
  groupTools: boolean;
  discussion: boolean;
  isolatedSession: boolean;
  formalTasks: boolean;
  workspaces: boolean;
  artifacts: boolean;
  textEvents: boolean;
  toolEvents: boolean;
  interactive: boolean;
  preciseCancel: boolean;
  statusQuery: boolean;
  restartRecovery: boolean;
  steer: boolean;
  attachments: boolean;
  usage: "exact" | "estimated" | "unknown";
  availability: "available" | "unavailable" | "unknown";
  source: "native-binding" | "external-binding" | "legacy-host" | "unavailable";
  mode: string | null;
  checkedAt: number | null;
}
export interface GroupActivityTool {
  id: string;
  name: string;
  title: string;
  input: unknown;
  output: unknown;
  error: unknown;
  status: "running" | "completed" | "failed";
  startedAt: number | null;
  updatedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  progress?: unknown;
}
export interface GroupActivity {
  groupId: string;
  discussionId: string | null;
  memberId: string;
  opportunityId: string | null;
  taskId: string | null;
  attemptId: string | null;
  runId: string | null;
  executionGeneration: string | null;
  phase:
    | "preparing"
    | "queued"
    | "running"
    | "retrying"
    | "tool"
    | "text"
    | "waiting_approval"
    | "waiting_input"
    | "compacting"
    | "compacted"
    | "stopping"
    | "reconciling"
    | "completed"
    | "failed"
    | "cancelled";
  title: string;
  eventSeq: number;
  streamGeneration: string | null;
  observedAt: number | null;
  lastProgressAt: number | null;
  tool: GroupActivityTool | null;
  recentTools: GroupActivityTool[];
  /** observedAt is the first observation of this status; retries only advance lastObservedAt. */
  compaction?: {
    status: "compacting" | "compacted";
    eventSeq: number;
    observedAt: number | null;
    lastObservedAt: number | null;
  } | null;
  textMessages?: Array<{ id: string; text: string; pending?: boolean; final?: boolean }>;
}
export interface GroupChatMemberCard {
  capabilities?: GroupParticipantCapabilities;
  role: string | null;
  position: string | null;
  specialties: string[];
  workingStyle: string | null;
  usesDefaultRole: boolean;
  usesDefaultStyle: boolean;
  missing: boolean;
  availability: "online" | "offline";
  runtime: string | null;
  model: string | null;
  sourceRevision: number | null;
  sourceDigest: string;
  exportDigest: string;
  disclosure: "verbatim" | "redacted";
  cardRevision: number;
  /** 群工具通道：原生恒为 true；外部成员取决于是否注册了 shoggoth MCP（D2）。旧卡可能没有。 */
  groupTools?: boolean;
  roleSnapshotId?: string;
  disclosurePolicyRevision?: number;
  freshness?: "current" | "refreshing" | "stale" | "missing";
  summaryMethod?: "model" | "deterministic";
  consultWhen?: string[];
}

export type GroupChatMemberRole =
  | {
      ok: true;
      memberId: string;
      handle: string;
      displayName: string;
      sourceType: "peer_role_document";
      sourceRevision: number | null;
      sourceDigest: string;
      exportDigest: string;
      disclosure: "verbatim" | "redacted";
      truncated: boolean;
      text: string;
      revisionId?: string;
      nextCursor?: string | null;
      offset?: number;
      totalBytes?: number;
      disclosurePolicyRevision?: number;
      changedSinceSeen?: boolean;
    }
  | {
      ok: false;
      code:
        | "member_not_found"
        | "access_revoked"
        | "source_unavailable"
        | "revision_unavailable"
        | "invalid_cursor";
    };

export interface GroupChatMemberRoleRevision {
  id: string;
  createdAt: number;
  sourceRevision: number | null;
  sourceDigest: string;
  exportDigest: string;
  disclosurePolicyRevision: number;
  disclosure: "verbatim" | "redacted";
}
export interface GroupChatMemberRoleHistory {
  snapshots: GroupChatMemberRoleRevision[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface GroupChatModelSelection {
  model: string;
  provider: string | null;
}
export interface GroupChatMemberModels {
  models: Array<{ id: string; name: string; provider: string | null }>;
  defaultModel: string | null;
}

export interface GroupChatMember {
  /** Only for private background chats anchored to this member's published group messages. */
  backgroundChatKey?: string;
  modelSelection?: GroupChatModelSelection | null;
  peerId?: string;
  card?: GroupChatMemberCard | null;
  /** The owning directory confirmed that this Agent was deleted or archived. */
  agentMissing?: boolean;
  id: string;
  groupId: string;
  backendId: string;
  agentId: string;
  displayName: string;
  handle: string;
  state: "active" | "removed";
  position: number;
  joinedSeq: number;
  leftSeq: number | null;
}

export type GroupChatAuthor =
  | { kind: "user" }
  | { kind: "member"; memberId: string }
  | { kind: "system" };

export interface ChatResponseMetadata {
  models?: string[];
  modelSource?: "reported" | "selected";
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    cacheWriteInputTokens?: number;
    totalTokens?: number;
  };
  context?: { usedTokens: number; windowTokens: number; quality: "exact" | "estimated" };
}

export const watchCardKinds = [
  "mail_draft",
  "mail_reply",
  "mail_reminder",
  "mail_attention",
  "mail_sent",
  "mail_uncertain",
  "gmail",
  "product_offer",
  "product",
  "github_pr",
  "workspace_file",
  "file",
  "web",
  "connector",
] as const;
export type WatchCardKind = (typeof watchCardKinds)[number];

export interface WatchMessageDetails {
  watchId?: string;
  cardKind?: WatchCardKind;
  action?: "agent_run";
  original?: boolean;
  quotedBody?: { intro: string; text: string };
  supplementOf?: string;
  files?: WatchFile[];
  title: string;
  sources: Array<{ label: string; href?: string; detail?: string }>;
}

export interface WatchFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface RuntimeFailureDetail {
  message: string;
  httpStatus?: number;
  upstreamCode?: string;
}

export interface GroupChatMessage {
  id: string;
  groupId: string;
  seq: number;
  threadId: string;
  author: GroupChatAuthor;
  body: string;
  mentions: {
    memberIds: string[];
    broadcast: boolean;
    unresolved: string[];
    unsupportedBroadcast?: boolean;
  };
  // 旧机制留下的事件（任务、协调者等）仍在历史里，统一显示成一行「群状态更新」。
  system?: {
    eventType:
      | "renamed"
      | "member_added"
      | "member_removed"
      | "turn_failed"
      | "turn_stopped"
      | "work_done"
      | "session_renewed"
      | string;
    memberId?: string;
    name?: string;
    previousName?: string;
    errorCode?: string;
    failure?: RuntimeFailureDetail;
  };
  fullResult?: { bytes: number; digest: string };
  watchDetails?: WatchMessageDetails;
  handoffs?: Array<{ memberId: string; excerpt: string }>;
  // 随消息发的附件（用户上传的，或成员从自己工作区发出的；存在媒体库里，用 /__api/inspirations/media?id= 读取）。
  attachments?: InspirationAttachment[];
  // 引用回复：被引用消息的序号、作者、摘录及附件元数据（随消息保存）。
  replyTo?: {
    seq: number;
    messageId: string;
    author: GroupChatAuthor;
    excerpt: string;
    attachments?: InspirationAttachment[];
  };
  // partial：成员让出发言位时已经写出的那段话；late：它在后台做完后交回的结果。
  origin?: {
    opportunityId?: string;
    runId?: string | null;
    discussionId?: string;
    partial?: boolean;
    late?: boolean;
    textItemId?: string;
    streaming?: boolean;
    cronJobId?: string;
    watchId?: string;
    watchEventId?: string;
  };
  createdAt: number;
  revision?: number;
  responseMetadata?: ChatResponseMetadata;
  /** Original public assistant-message boundaries, retained after the turn settles. */
  replyMessages?: Array<{ id: string; text: string }>;
}

export interface GroupResultPage {
  offset: number;
  nextOffset: number | null;
  totalBytes: number;
  digest: string;
  text: string;
}

export interface GroupExecutionRecovery {
  type: "execution" | "result";
  reason: string;
  since: number;
  cancelRequested: boolean;
}

export interface GroupChatView {
  ownerScope?: string;
  group: GroupChat;
  /** 这一刻实际先答的成员（群主离线时为顺延的那位）。 */
  currentOwnerId: string | null;
  members: GroupChatMember[];
  /** 正在进行的一轮：发言顺序与每一位的状态。 */
  round: {
    id: string;
    causeMessageId: string;
    order: Array<{
      opportunityId: string;
      memberId: string;
      state: "queued" | "running" | "waiting" | "replied" | "passed" | "failed" | "cancelled";
      released: boolean;
      releasedReason: "working" | "approval" | "busy" | "timeout" | "idle" | "stopped" | null;
      errorCode: string | null;
    }>;
  } | null;
  // 正在发言（floor）或已让出发言位、在后台干活（released）的成员。draft：草稿只在内存、不进群日志。
  activeTurns: Array<{
    opportunityId: string;
    memberId: string;
    discussionId?: string;
    startedAt: number | null;
    inputThroughSeq?: number | null;
    floor: boolean;
    released: boolean;
    releasedReason: "working" | "approval" | "busy" | "timeout" | "idle" | "stopped" | null;
    releasedAt?: number | null;
    draft?: string | null;
    individualMessages?: boolean;
    dispatchState?: "queued" | null;
    queueReason?: "execution_unconfirmed" | null;
    recovery?: GroupExecutionRecovery | null;
    stopping?: boolean;
    activity?: GroupActivity | null;
  }>;
  queuedMemberIds: string[];
  // 成员在群里用的内部会话（网关形式的 key）；聊天页与通知据此排除它们。
  internalSessionKeys: string[];
  // 成员回合在等用户审批 / 补充输入；用 ChatPromptCard 渲染，回应只交给原运行。
  pendingInteractions?: Array<{
    opportunityId: string;
    memberId: string;
    status: "pending" | "responded";
    request: InteractiveRequestV1;
    context: { command: string | null; cwd: string | null } | null;
    occurredAt: number;
  }>;
  lastMessage?: GroupChatMessage | null;
}

export type WebProvider = "exa" | "brave" | "tavily" | "tinyfish";
export type WebProviderConfig = {
  searchProvider: WebProvider;
  fetchProvider: "direct" | Exclude<WebProvider, "brave">;
};
export interface WebSettingsSnapshot {
  revision: number;
  config: WebProviderConfig;
  credentials: Record<WebProvider, { configured: boolean; revision: number | null }>;
}
export type LearningMode = "off" | "review" | "auto";
export interface LearningConfig {
  mode: LearningMode;
  model: string | null;
  maxInputTokens: number | null;
  toolResultThreshold: number;
  turnThreshold: number;
  curationEnabled: boolean;
}
export interface LearningStatus {
  supported: boolean;
  settings?: { revision: number; config: LearningConfig; coverageStartedAt: number };
  capability?: {
    supported: boolean;
    reason: string | null;
    runtime: string | null;
    model: string | null;
    followsAgentDefault: boolean;
    maxIterations: number;
    maxInputTokens: number | null;
  };
  budget?: {
    day: string;
    tokens: number;
    runs: number;
    globalTokens: number;
    unknownCalls: number;
  };
  running?: boolean;
  latestRunId?: string | null;
  agentName?: string;
  curation?: {
    kind: "merge_suggestion" | "archive_suggestion";
    skillIds: string[];
    title: string;
    reason: string;
  }[];
}
export interface LearnedSkill {
  id: string;
  name: string;
  title: string;
  description: string;
  head: string;
  revision: number;
  owner: "managed" | "user";
  pinned: boolean;
  archived: boolean;
  revoked: boolean;
  createdAt: number;
  updatedAt: number;
  observation?: "unused_14_days" | null;
  usage?: {
    reads: number;
    selections: number;
    exposures: number;
    correctionSignals: number;
    lastUsedAt: number | null;
    outcomes: { outcome: string | null; count: number }[];
  };
}
export interface LearningJob {
  id: string;
  revision: number;
  state: string;
  reason: string | null;
  createdAt: number;
  updatedAt: number;
  resultSkillId: string | null;
  runIds: string[];
  sourceCount: number;
  proposal: {
    action: string;
    title: string | null;
    description: string | null;
    reason: string;
  } | null;
  calls: {
    attempt: number;
    state: string;
    model: string | null;
    runtime: string | null;
    estimatedInputTokens: number;
    reservedTokens: number;
    usage: { inputTokens: number; outputTokens: number } | null;
  }[];
}
export interface LearningPage<T> {
  supported: boolean;
  items: T[];
  nextCursor: number | null;
}
export interface LearnedSkillDetail {
  skill: LearnedSkill;
  version: {
    hash: string;
    title: string;
    description: string;
    createdAt: number;
    reason: string;
    baseVersionHash: string | null;
    sources: { runId: string; sessionId: string }[];
    sourceTaskCount: number;
    sourceEventCount: number;
  };
  files: { path: string; content: string }[];
  history: {
    hash: string;
    createdAt: number;
    reason: string;
    baseVersionHash: string | null;
    revoked: boolean;
  }[];
  changes: {
    id: string;
    action: string;
    actor: string;
    createdAt: number;
    reason: string;
    beforeHash: string | null;
    afterHash: string;
  }[];
  usage: NonNullable<LearnedSkill["usage"]>;
}
export interface LearningProposal {
  id: string;
  revision: number;
  state: string;
  runIds: string[];
  sourceCount: number;
  proposal: {
    action: "create" | "patch";
    title: string;
    description: string;
    reason: string;
    body: string;
    skillId?: string;
    baseVersionHash?: string;
    references: { path: string; content: string }[];
  };
}
