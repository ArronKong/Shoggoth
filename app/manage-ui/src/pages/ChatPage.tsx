import {
backendTelemetryType,measureTelemetry,telemetryCount,telemetryList,useTelemetryOperations,useTelemetrySnapshot,type TelemetryOperation
} from "../lib/productTelemetry";
import { useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type Dispatch,type ReactNode,type SetStateAction } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { CompanionPanel, VoiceTurn } from "../lib/desktop-companion";
import { companionMessages } from "./CompanionVoiceLog";
import "../i18n/chatArtifactsResources";
import { acknowledgeDashboardPrompt } from "../lib/dashboardPromptResponses";
import { codexDesktopWriterHintKey } from "../lib/codexDesktopWriter";
import { type ChatRunWaitState } from "../components/ChatRunWait";
import ChatServiceRecoveryNotice from "../components/ChatServiceRecoveryNotice";
import ChatStatusNotice from "../components/ChatStatusNotice";
import { type ChatToastNotice } from "../components/ChatToast";
import { useSessionRuntimeModels } from "../lib/useSessionRuntimeModels";
import { useAgentModelCatalog } from "../lib/useAgentModelCatalog";
import { runShoggothBackgroundAction,getShoggothProductStatus } from "../api/client";
import { prewarmChatSession } from "../api/client";
import { listBackgroundTaskApprovals } from "../api/client";
import type { BackgroundTask } from "../types";
import { useChatExcerpts,readChatExcerpts,restoreExcerptDraft,type AskAboutExcerpt } from "../lib/chatExcerpts";
import { useChatReport } from "../components/ChatReport";
import type { PinnedReportHost } from "../components/PinnedReportSlot";
import type { ChatSelectionAnchor } from "../types";
import { setInspirationChatSession } from "../lib/inspiration-navigation";
import { type InspirationCitation } from "../lib/markdown";
import type { ChatLightboxMedia } from "../components/ChatMediaLightbox";
import ChatPlanDock from "../components/ChatPlanDock";
import { chatMessagesWithoutPlans,latestChatPlan,type ChatPlanEntry as PlanEntry } from "../lib/chatPlan";
import { groupNativeUiHistory,type NativePageArtifactPart } from "../lib/chatUiContent";
import { batchAttachmentReads,imgCacheKey,getImages,fileCacheKey,getFiles,getOperationAttachments } from "../lib/imageCache";
import {
clearCachedChatHistoryExcept,
deleteCachedChatHistory,
getCachedChatHistory,
putCachedChatHistory,
} from "../lib/chatHistoryCache";
import { createChatHistoryPager } from "../lib/chatHistoryPager";
import {
canSendSession as canSendSessionByReadiness,
createChatHistoryController as createHistoryController,
createChatSendController as createSendController,
type ChatSendController,
} from "../lib/chatHistoryRuntime";
import { SlashCatalogStore } from "../lib/slashCatalog";
import { translateSlashDescription } from "../lib/slashDescription";
import {
type SlashCommand
} from "../lib/slashCommands";
import { isBareErrorCode,translateGatewayError } from "../lib/gatewayErrors";
import { createExecApprovalController,isOpenClawExecApproval } from "../lib/openclawExecApprovals";
import {
buildChatSendParams,
runtimeComposerChoice,type ComposerModelSelection,createLatestRequestGuard,keyedChatMessages,
gatewayRequestPayloadBudget,takePendingRpc,
type ChatAttachment,type PendingRpcEntry
} from "../lib/chatRuntime";
import {
sessionReadAt,hasUnreadReply,
observeSessionReply,readSessionThrough,supportsSessionUnread
} from "../lib/chatUnread";
import { useChatUnread } from "../lib/useChatUnread";
import { ChatReplyScroll,chatContentTop } from "../lib/chatReplyScroll";
import type { ChatAgentPanelKind } from "./ChatAgentPanel";
import {
type PendingNativeChatStop,chatVerificationNoticeKey
} from "../lib/chatSendRecovery";
import { createOptimisticChatHistory } from "../lib/chatOptimisticHistory";
import { createChatSlashHistory } from "../lib/chatSlashHistory";
import { createOpenClawPreambles } from "../lib/openclawPreambles";
import {
chatPromptAttentionOf,type ChatPromptAttention,
type ChatPromptEntry,
type ChatPromptResponse
} from "./ChatPromptCard";
import { applyPromptHistory, promptHistoryAnchor, promptMessageHasText } from "../lib/chatPromptHistory";
import { useConfirm,useToast } from "../components/ui";
import {
canPinCanvasToBoard,
canReadSessionBoard,
sameSessionBoardWidgetIdentity,
sessionBoardScopeKey,
shouldAdoptSessionBoardRevision,
shouldApplySessionBoardResult,type SessionBoardViewMode
} from "./chat-session-board/sessionBoardModel";
import {
createTimeline,reduceTimeline,type TurnEvent,type TurnStep
} from "../lib/turnTimeline";
import { isBackgroundSession, isVisibleSession } from "../lib/sessionKind";
import { sessionRuntimeReadiness } from "../lib/runtimeVisibility";
import { createSubagentActivity } from "../lib/chatSubagentActivity";
import { applyChatSessionAgentNames,mergeLinkedSessionRows,moveRenamedAgentDrafts } from "../lib/chatSessionNavigation";
import { mergeIncompleteSessionRows, retainOfflineAgentSessions } from "../lib/sessionListCompleteness";
import { isInterSessionUserMessage,isScheduledCronUserMessage } from "../lib/chatMessageVisibility";
import { createAgentNameIndex,type AgentNameIndex } from "../lib/agentDisplay";
import { isChatAgentListed,updateChatAgentRoster,type ChatAgentRoster } from "../lib/chatAgentRoster";
import {
backendOfAgentRows,
backendOfSessionRows,supportsBackendAttachments
} from "../lib/chatBackend";
import {
chatSurfacesOf,
requiresExplicitComposerModel,
supportsAuthoritativeOperationRecovery,supportsOptimisticHistory,usesAgentModelCatalog,usesQuietModelPatch
} from "./chat/chatCapabilities";
import { useRegisterPageRefresh } from "../lib/page-refresh";
import { localizePermissionMode } from "../lib/permissionModeText";
import "./ChatPage.css";
import { MESSAGE_PINNING_ENABLED } from "./ChatMessageActions";
import { createGroupPanelCache } from "../lib/groupPanelCache";
import { GROUP_NATIVE_BACKEND_ID,useGroupChats,type GroupCandidateAgent } from "../lib/groupChat";
import type {
BackendStatus,ChatCapabilities,
ChatPermissionModeOption,
GlobalChatSearchHit,
GlobalChatSearchResult,
GlobalGroupChatSearchHit,
GroupChatMember,
  GroupChatMessage,
  InteractiveRequestV1,
  OpenClawProgressCard,OpenClawQuestionPromptEntry,
SessionAdvancedDescription,SessionBoardOp,
SessionBoardResult,
SessionBoardWidget,
UnifiedModel
} from "../types";
import { useBackendCatalog,useEnabledBackends } from "../lib/backends";
import { sortBackendTabs } from "../lib/backendTabOrder";
import {
describeSession,getChatCacheScope,getSessionBoard,
grantSessionBoardWidget,
listSlashCommands,
pinSessionCanvas,updateSessionBoard,
reconnectAgent,
revealAttachment,
revealPath
} from "../api/client";
import { defaultModelForScope } from "../model-identity";


import {
LiveStatus,
SessionRow,
isSessionReplyPending,
SessionListSnapshot,PendingSearchJump,GatewayContractSnapshot,gatewaySupportsQuestions,
gatewaySupportsProgressCards,normalizeOpenClawQuestionPrompt,
isOpenClawQuestionPrompt,
openClawQuestionResolveParams,
progressCardPlan,
normalizeOpenClawProgressCard,ContinuationReference,
ChatMsg,
ChatTurnActivity,visibleTimelineSteps,
agentOf,
inheritedModelChoice,pendingChatSendStore,
pendingNativeChatStopStore,STOP_NOTICE_DELAY_MS,
readPendingTrackedSends,hasPendingTrackedSend,CHAT_SEND_IDEMPOTENCY_SAMPLE,
QUEUE_FLUSH_DELAY_MS,
SlashSend,
QueuedMsg,
msgText,OPENCLAW_MEDIA_PLACEHOLDER,extractAttachmentMarkers,isHeartbeatNoise,isInterruptMarker,chatHistoryWindow,
chatHistoryPageStart,
rawHistoryId,chatAgentDisplayName,
shouldRefreshChatAvatars,THINK_LEVEL_LABELS,readSessionCache,
writeSessionCache,writeLastActive,readChosenSessions,
writeChosenSessions,readActivity,
recordActivity,latestUnreadReplyTime,latestUserIndex,
latestHistoryPreview,
HIDDEN_PREFIX,
PINNED_PREFIX,
readIdSet,
writeIdSet,normalize,
ToolEntry,composePendingParts,applyToolStream,retainLiveLayout,canSteerActiveChat,
Group,isRealActivity,
collapseErrorRuns,groupMessages,NativeTurnTimeline,
absorbTurnTimelines,MessageAttachment,
copyChatMessage,
ChatMessageMenuTarget,
sessionAgentScope,
sessionName,
inputReports,
projectInputReports,
withCompanionQuestion
} from "./chat/chatMessageModel";
import { BackgroundTaskConversation, emptyChatThreadRun, updateChatThreadRun, useChatMarkdownImages } from "./chat/ChatThreadView";
import {
ChatPageHistoryFixture,
createChatPageTestFixture,
type ChatPageTestDeps,
} from "./chat/ChatPageFixture";

import { useChatGatewayEvents } from "./chat/useChatGatewayEvents";
import { renderChatPageView } from "./chat/ChatPageView";
import { useChatSidebarData } from "./chat/useChatSidebarData";
import { useChatDerivedState } from "./chat/useChatDerivedState";
import { useChatAttachments } from "./chat/useChatAttachments";
import { useChatMessageActions } from "./chat/useChatMessageActions";
import { useChatSendAndSlash } from "./chat/useChatSendAndSlash";
import { useChatHistoryOps } from "./chat/useChatHistoryOps";
import { useChatSendRecovery } from "./chat/useChatSendRecovery";
export const createChatHistoryController = createHistoryController;
export const createChatSendController = createSendController;
export {
  chatHistoryWindow,
  chatHistoryPageStart,
  chatAgentDisplayName,
  shouldRefreshChatAvatars,
  canSteerActiveChat,
  emptyChatThreadRun,
  updateChatThreadRun,
  BackgroundTaskConversation,
  createChatPageTestFixture,
};

// A companion has a fixed conversation and its own window chrome, screenshot
// capture and voice input. The broker, history, live events, cards and their
// handlers below are the very same ones used by the full chat window.
interface CompanionLayout {
  state: CompanionPanel;
  voiceTurns: VoiceTurn[];
  logClass: string;
  latestClass: string;
  session(): Promise<{ result?: SessionRow }>;
  hasThread(visible: boolean): void;
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  inputRef: { current: HTMLTextAreaElement | null };
  send(text: string): Promise<boolean>;
  renderComposer(actions: { submit(): void; stop(): void; running: boolean; stopping: boolean; waiting: boolean }): ReactNode;
}

export function CompanionChatThread(props: CompanionLayout) {
  return <ChatPageApp key={props.state.sessionKey} serviceNeedsApplicationsFolder={false} companion={props} />;
}

function ChatPageApp({ serviceNeedsApplicationsFolder, companion, pinnedReport }: {
  serviceNeedsApplicationsFolder: boolean; companion?: CompanionLayout; pinnedReport?: PinnedReportHost | null;
}) {
  const fixedKey = companion?.state.sessionKey;
  const panel = companion?.state;
  const fixedSession = useMemo<SessionRow | null>(() => fixedKey && panel ? {
    key: fixedKey, backendId: panel.backendId, agentId: panel.agentId, agentName: panel.name,
  } : null, [fixedKey, panel?.backendId, panel?.agentId, panel?.name]);
  const readFixedSession = companion?.session;
  const routerLocation = useLocation();
  const { t, i18n } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const confirm = useConfirm();
  const appToast = useToast();
  const chatBackendCatalog = useBackendCatalog("chat");
  const enabledChatBackends = useEnabledBackends("chat");
  const chatBackendScopeKey = [...enabledChatBackends].sort().join(",");
  const chatBackendDescriptors = useMemo(
    () => new Map(chatBackendCatalog.map((descriptor) => [descriptor.id, descriptor])),
    [chatBackendCatalog],
  );
  const wsRef = useRef<WebSocket | null>(null);
  const hadConnectedRef = useRef(false);
  const pending = useRef<Map<string, PendingRpcEntry<WebSocket>>>(new Map());
  const reqId = useRef(1);
  const activeKeyRef = useRef<string | null>(null);
  // Conversations whose send is waiting for a model pick to be written.
  const awaitingPickRef = useRef<Set<string>>(new Set());
  // App-owned, broker-sanitized hello snapshot. It is intentionally kept in
  // memory only: negotiated methods/scopes/policy change with each connection,
  // and persisting them would turn stale capabilities into authority.
  const [gatewayContract, setGatewayContract] = useState<GatewayContractSnapshot | null>(null);
  const gatewayContractRef = useRef<GatewayContractSnapshot | null>(null);
  const progressCardsRef = useRef<Map<string, OpenClawProgressCard>>(new Map());
  const progressEventEpochRef = useRef<Map<string, number>>(new Map());
  // Session keys with an in-flight generation. Per-session so switching away
  // doesn't freeze other sessions' composers, and switching back can restore
  // the streaming placeholder. `sending` mirrors this for the ACTIVE session.
  const [pendingNativeStops, setPendingNativeStops] = useState(() => new Map(
    pendingNativeChatStopStore.read().map(entry => [entry.key, entry])));
  const nativeStopsRef = useRef(pendingNativeStops);
  const stopRequestsRef = useRef(new Set<string>());
  // Keep the display deadline across topic switches, outside the durable stop identity.
  const stopNoticeDeadlines = useRef(new WeakMap<PendingNativeChatStop, number>());
  const [overdueStop, setOverdueStop] = useState<PendingNativeChatStop>();
  const observedNativeRunBySessionRef = useRef(new Map<string, string>());
  const inFlightRef = useRef<Set<string>>(new Set([
    ...readPendingTrackedSends().filter(entry => entry.terminalObserved !== true).map(entry => entry.key),
    ...pendingNativeStops.keys(),
  ]));
  // A user can continue a report in its original Cron session. Track this turn's
  // origin separately from the session kind, including retained local sends.
  const interactiveRunsRef = useRef<Set<string>>(new Set(inFlightRef.current));

  const [connected, setConnected] = useState(false);
  // 曾经成功连上过（onopen 落一次，之后不回退）——断线横幅据此在「连接中…」（冷启动）
  // 与「连接已断开，正在重连…」（掉线自愈）之间选词。
  const [everConnected, setEverConnected] = useState(false);
  // Cache seed gets the SAME persisted last-activity corrections the live fetch
  // applies, so the first paint's times/order aren't a wall of stale "13h" rows
  // that visibly snap once the WS list lands.
  const [allSessions, setSessions] = useState<SessionRow[]>(() => {
    if (fixedSession) return [fixedSession];
    const act = readActivity();
    return readSessionCache()
      .map((s) => {
        const known = act[s.key] ?? 0;
        return known > (s.updatedAt ?? 0) ? { ...s, updatedAt: known } : s;
      })
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  });
  // Keep source metadata for old links, while cache, live refresh and immersive
  // mode share the same visible list for selection, previews and unread counts.
  const visibleInView = useCallback((row?: Partial<SessionRow>) =>
    fixedKey ? row?.key === fixedKey : isVisibleSession(row), [fixedKey]);
  const sessions = useMemo(() => allSessions.filter(visibleInView), [allSessions, visibleInView]);
  const sessionsRef = useRef<SessionRow[]>(allSessions);
  sessionsRef.current = allSessions;
  // sessions.list carries stable ids but OpenClaw does not guarantee a current
  // agentName. Seed from cache, then replace from agents.list on each list refresh.
  const agentNamesRef = useRef<AgentNameIndex>(createAgentNameIndex(
    sessions.flatMap((row) => row.agentName
      ? [{ id: agentOf(row.key), name: row.agentName }]
      : []),
  ));
  // Session history is retained independently of current Agent membership.
  // Unknown/partial rosters keep cached entries until removal is confirmed.
  const [agentRoster, setAgentRoster] = useState<ChatAgentRoster>(() => new Map());
  const [rosterObserved, setRosterObserved] = useState(false);
  useTelemetrySnapshot("agent", rosterObserved ? agentRoster : null, roster =>
    telemetryCount("agent_count", [...roster.values()].reduce((count, rows) => count + rows.size, 0)));
  const backendOfSession = useCallback(
    (key: string) => backendOfSessionRows(sessionsRef.current, key, agentOf(key)),
    [],
  );
  const chatBackendDescriptorsRef = useRef(chatBackendDescriptors);
  chatBackendDescriptorsRef.current = chatBackendDescriptors;
  const sessionSupportsDurableStop = useCallback((key: string) =>
    chatBackendDescriptorsRef.current.get(backendOfSession(key))?.surfaces.durableChatStop === true, [backendOfSession]);
  const backendOfKnownAgent = useCallback(
    (agentId: string) => backendOfAgentRows(sessionsRef.current, agentId),
    [],
  );
  // False until the first live sessions.list lands — cache-painted times/models
  // render dimmed (is-stale) so stale values read as provisional, not truth.
  const [listLive, setListLive] = useState(false);
  const [backendStatuses, setBackendStatuses] = useState<BackendStatus[] | null>(null);
  useTelemetrySnapshot("backend", backendStatuses, rows => telemetryList("configured_backend_types",
    rows.filter(row => row?.connected === true && !row.disabled).map(row => backendTelemetryType(row.id))));
  // Set of backend ids that are currently CONNECTED, from the same /__api/status
  // the 设置 page uses. The agent list / session caches (localStorage + the proxy's
  // injected Hermes rows) keep painting agents from disconnected backends; this is
  // the live truth we filter the list against. `null` = not probed yet → don't
  // filter (preserves the stale-while-revalidate instant paint); once probed it's a
  // real set, so a fully-offline backend yields an empty set and its agents vanish.
  const connectedBackends = useMemo(() => backendStatuses && new Set(
    backendStatuses.filter(backend => backend?.connected && backend.id).map(backend => backend.id),
  ), [backendStatuses]);
  const connectedOnceBackendsRef = useRef(new Set<string>());
  // 正在启动的后端（status 的 info.starting，契约见 agent-backend.js getStatus）。
  // 冷启动要拉起多个 dashboard 进程的后端（Hermes）在这个窗口里 connected=false
  // 却不是故障，若按离线过滤，缓存里它的 agent 会整组消失、就绪后再凭空冒出来
  // ——看起来像「加载不出来」。所以列表可见性 = connected ∪ starting，而在线灰点
  // 仍只认 connected：行留在原位、暗着，等它转绿。
  const [startingBackends, setStartingBackends] = useState<Set<string>>(new Set());
  const [recoveryBackends, setRecoveryBackends] = useState<Set<string>>(new Set());
  const [serviceRecoveryBusy, setServiceRecoveryBusy] = useState(false);
  const serviceRecoveryBusyRef = useRef(false);
  const observedRecoveryBackendsRef = useRef(new Set<string>());
  // Hermes 可用性按 profile/agent 精确到会话；历史重试只在目标 agent ready 后触发。
  const [readyAgentIds, setReadyAgentIds] = useState<Set<string>>(new Set());
  // 用户保存的连接配置立即生效，不等待下一次 status 轮询。
  // 这是**明确意图**，与意外断线语义相反：它的 agent 行照旧整组消失，不留灰行。
  const disabledBackends = useMemo(() => new Set([
    ...chatBackendCatalog.filter(backend => !enabledChatBackends.includes(backend.id)).map(backend => backend.id),
    ...(backendStatuses ?? []).filter(backend => backend.disabled).map(backend => backend.id),
  ]), [chatBackendCatalog, enabledChatBackends, backendStatuses]);
  const [reconnectingAgents, setReconnectingAgents] = useState<ReadonlySet<string>>(new Set());
  const [failedReconnect, setFailedReconnect] = useState<string | null>(null);
  // sessions.list can observe a missing Dashboard before the next status poll.
  // A positive status alone cannot prove that this Agent's sessions are usable.
  const unavailableAgents = useMemo(() => new Set(allSessions.filter(row => row.agentOffline).map(sessionAgentScope)), [allSessions]);
  const agentConnectionState = (backend: string, id: string) => {
    const status = backendStatuses?.find(row => row.id === backend);
    if (disabledBackends.has(backend) || !isChatAgentListed(agentRoster, backend, id)) return;
    const scope = JSON.stringify([backend, id]);
    if (reconnectingAgents.has(scope) || status?.info?.connectingAgentIds?.includes(id)) return "connecting";
    if (status?.info?.reconnectableAgentIds?.includes(id)) return "offline";
    if (unavailableAgents.has(scope)) return "connecting";
  };
  const groupMemberConnection = useCallback((member: GroupChatMember) => {
    // Paired members use their own host's status from the member card.
    if (member.peerId) return undefined;
    if (disabledBackends.has(member.backendId)) return false;
    const status = backendStatuses?.find(row => row?.id === member.backendId);
    if (status?.disabled === true || status?.connected === false) return false;
    if (status?.connected !== true) return undefined;
    const readyAgents = status.info?.readyAgentIds;
    return !Array.isArray(readyAgents) || readyAgents.includes(member.agentId);
  }, [backendStatuses, disabledBackends]);
  // WS 的 onmessage 闭包（agents.changed）要触发状态复查 → 把探测函数镜像进 ref。
  const refreshStatusRef = useRef<(() => Promise<void>) | null>(null);
  // 降级窗口里 proxy 本地合成的 sessions.list 会**整段缺掉**不可达后端的行，它自报
  // `degradedBackends`。记下最近一次的缺席名单，setSessions 据此保留那些后端的旧行——
  // 否则网关一重启 agent 整组蒸发，连 localStorage 缓存都被残缺列表覆盖（重开也看不到）。
  const degradedBackendsRef = useRef<Set<string>>(new Set());
  const sessionListGuardRef = useRef<ReturnType<typeof createLatestRequestGuard> | null>(null);
  if (!sessionListGuardRef.current) sessionListGuardRef.current = createLatestRequestGuard();
  const sessionListGuard = sessionListGuardRef.current;
  // 上面那个合并要读「上一份列表」，而它发生在 WS 事件闭包里 → render-time 镜像成 ref
  // （与 refreshStatusRef / historyErrorRef 同款模式）。
  // Refresh after uploads or returning from management, not on window focus:
  // changing the version remounts every avatar and discards its loaded image.
  const [avatarVersion, setAvatarVersion] = useState(0);
  // 沉浸模式开关：fixed 覆盖层盖在 .chat-shell 之上，底下 ChatPage 保活不卸载。localStorage 持久。
  const [immersive, setImmersive] = useState<boolean>(() => {
    if (fixedKey) return false;
    try { return localStorage.getItem("shoggoth.chat.immersive.v1") === "1"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem("shoggoth.chat.immersive.v1", immersive ? "1" : "0"); } catch { /* ignore */ }
  }, [immersive]);
  // 沉浸 composer 的 textarea + 沉浸态镜像 ref：focusComposer / type-anywhere 在沉浸打开时
  // 必须落焦沉浸层的输入框——普通 composer 被覆盖层盖住，聚焦它等于把键击打进看不见的框。
  const immersiveInputRef = useRef<HTMLTextAreaElement | null>(null);
  // Keep only the current local turn per session. A second conversation can
  // send and finish while the first one is still streaming.
  const replyTurns = useRef(new Map<string, { sequence: number; userKey?: string }>()).current;
  const nextSendSeq = useRef(0);
  const [sendSeq, setSendSeq] = useState(0);
  const immersiveRef = useRef(immersive);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [citedIdea, setCitedIdea] = useState<InspirationCitation | null>(null);
  const [citedIdeaOpen, setCitedIdeaOpen] = useState(false);
  const openCitedIdea = useCallback((citation: InspirationCitation) => {
    setCitedIdea(citation);
    setCitedIdeaOpen(true);
  }, []);
  useEffect(() => { setCitedIdea(null); setCitedIdeaOpen(false); }, [activeKey, routerLocation.pathname]);
  // 打开的群面板替换右侧对话区（对话区只隐藏不卸载）。
  // 记下打开群时的 activeKey——任何入口切换到别的会话都会自动回到普通聊天。
  const [openGroup, setOpenGroup] = useState<{
    groupId: string; activeKey: string | null; searchTarget?: { ownerScope: string; message?: GroupChatMessage };
    backgroundApproval?: { sessionKey: string; taskId: string };
    continuationOwnerScope?: string;
    fromLink?: boolean;
  } | null>(null);
  const [agentMenu, setAgentMenu] = useState<{ x: number; y: number; agent: GroupCandidateAgent } | null>(null);
  const [createDialog, setCreateDialog] = useState<
    { kind: "agent"; backendId: string } | { kind: "group"; initial?: GroupCandidateAgent } | null
  >(null);
  const { groups: allGroupChats, enabled: groupChatEnabled, refresh: refreshGroupChats } = useGroupChats(!fixedKey);
  // 群成员在群里用的内部会话不进入普通会话列表（原生的由服务端过滤，外部后端的在这里排除）。
  const groupInternalKeys = useMemo(() => new Set(allGroupChats.flatMap((gc) => Array.isArray(gc.internalSessionKeys)
    ? gc.internalSessionKeys : [])), [allGroupChats]);
  const [groupPanelCache] = useState(createGroupPanelCache);
  // 群功能关闭时不显示群，但内部会话的排除仍按全部群计算（见 groupInternalKeys）。
  const groupChats = useMemo(() => (groupChatEnabled ? allGroupChats : []), [groupChatEnabled, allGroupChats]);
  const currentGroup = openGroup && (openGroup.fromLink || openGroup.activeKey === activeKey) ? openGroup : null;
  const groupRow = groupChats.find(group => group.group.id === currentGroup?.groupId);
  const activeGroupId = currentGroup && groupChatEnabled
    && (currentGroup.continuationOwnerScope ? groupRow?.ownerScope === currentGroup.continuationOwnerScope
      && groupRow.group.status === "active" : groupRow || currentGroup.searchTarget)
    ? currentGroup.groupId : null;
  const excerpts = useChatExcerpts(activeGroupId ? null : activeKey);
  const draftExcerpts = excerpts.filter(item => !item.sent);
  const activeGroupIdRef = useRef(activeGroupId);
  activeGroupIdRef.current = activeGroupId;
  const groupCacheScope = currentGroup?.continuationOwnerScope ?? groupRow?.ownerScope ?? currentGroup?.searchTarget?.ownerScope;
  // Click-to-zoom overlay for chat media (agent MEDIA: images + user-sent images
  // and videos). Holds what to show full-size, null = closed. Videos play with
  // native controls; images render as before.
  const [lightbox, setLightbox] = useState<ChatLightboxMedia | null>(null);
  // The expanded view follows the selected reducer instance through its terminal
  // event. A new turn may reuse step IDs, but must not replace the selected turn.
  const [timelineModal, setTimelineModal] = useState<(ChatTurnActivity & { sessionKey: string; timeline?: NativeTurnTimeline;
    noticeState?: "loading" | "unavailable" | "empty" }) | null>(null);
  const openTimelineModal = useCallback(({ steps, live, runId, timing, recoveredSteps }: ChatTurnActivity) => {
    const sessionKey = activeKeyRef.current;
    if (!sessionKey) return;
    setTimelineModal({ sessionKey, steps, timing, recoveredSteps,
      runId: runId ?? (live ? observedRunBySessionRef.current.get(sessionKey) : undefined),
      timeline: live ? liveTimelinesRef.current.get(sessionKey) : undefined });
  }, []);
  useEffect(() => { setTimelineModal(null); }, [activeKey, activeGroupId]);
  // A native Run already has a single projection across its user/assistant bubbles.
  const liveStepsFor = (m: ChatMsg): TurnStep[] => {
    if (!m.pending) return [];
    const key = activeKeyRef.current || "";
    const tl = liveTimelinesRef.current.get(key);
    if (tl?.nativeRunId) return [];
    return visibleTimelineSteps(tl?.steps ?? []);
  };
  useEffect(() => { setLightbox(null); }, [activeKey, activeGroupId, routerLocation.pathname]);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const messagesRef = useRef<ChatMsg[]>(messages);
  messagesRef.current = messages;
  // composer 选择器显示「实际在用」的模型时，记录用户刚手动选的模型，使其在下一条
  // 回答回来前不被上一条回答的实际模型盖掉（见 displayModel / 下方清除 effect）。
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  // True once the active session's history load has SUCCEEDED — distinguishes a
  // genuinely empty session (show "no messages") from the load-in-flight window
  // (where messages is also [] but we must stay blank). Reset on every openSession,
  // set only in loadHistory's success path (errors stay false → blank, self-heals
  // on reconnect). Empty-state also gates on !sending so a session mid-first-turn
  // doesn't flash it.
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // 缓存已可见不等于权威 history 已加载；归档、空态和活动记账只认 historyLoaded。
  const [historyVisible, setHistoryVisible] = useState(false);
  const historyLoadedRef = useRef(false);
  const historyVisibleRef = useRef(false);
  // Initial chat.history failure for the open session. Rendered as an explicit
  // error + retry instead of a silent blank thread — a wiped screen after an
  // agent switch reads as "my message vanished" (2026-07-14 incident).
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [earlierHistory, setEarlierHistory] = useState<{ key: string; cursor: string | null; loading: boolean; error: boolean }>({ key: "", cursor: null, loading: false, error: false });
  const earlierHistoryRef = useRef(earlierHistory);
  earlierHistoryRef.current = earlierHistory;
  // A successful read alone must not put an end-of-history note above the chat.
  // Only a user pulling upward at the top asks to see that boundary.
  const [historyBoundaryKey, setHistoryBoundaryKey] = useState<string | null>(null);
  useEffect(() => { setHistoryBoundaryKey(null); }, [activeKey, immersive]);
  // onmessage 闭包（agents.changed）里要读当前错误态 → render-time 镜像成 ref。
  const historyErrorRef = useRef<string | null>(null);
  historyErrorRef.current = historyError;
  // Sealed/reset archive (older physical transcripts of the active session) —
  // loaded on demand and prepended above the live thread. Keyed to the session it
  // belongs to so switching sessions resets the control.
  const [archive, setArchive] = useState<{
    key: string;
    status: "idle" | "loading" | "loaded" | "empty" | "unsupported" | "error";
    count?: number;
    hasMore?: boolean;
    error?: string;
  }>({ key: "", status: "idle" });
  // Set just before an archive prepend so the scroll handler keeps the prior
  // viewport anchored (older messages were inserted ABOVE) instead of jumping.
  const prependAnchorRef = useRef<{ height: number; node?: HTMLElement; top?: number; messageKey?: string; bubbleIndex?: number } | null>(null);
  // Synchronous re-entrancy guard so a burst of scroll/wheel events fires the
  // archive fetch at most once (state updates are async).
  // 跨会话搜索命中的会话可能不在 sessions.list 里（Hermes FTS 覆盖整库，列表按 profile 截断），
  // 此时会为它合成一行。但 onopen / agents.changed / refreshChat 都用 fetchAllSessions 的结果
  // 整体覆盖 sessions —— 合成行被抹掉后 active 变 null，面板退回「请选择会话」，而 activeKey
  // 仍非空导致自动落位 effect 也不重选。这里记住合成行，整体覆盖时并回去。
  const syntheticRowsRef = useRef<Map<string, SessionRow>>(new Map());
  const retiredMainDrafts = useRef(new Map<string, string>());
  const mergeSynthetic = useCallback((rows: SessionRow[], authoritativeRows?: SessionRow[]): SessionRow[] =>
    mergeLinkedSessionRows(rows, syntheticRowsRef.current, authoritativeRows), []);
  // 落地一份新拉的 sessions：先把降级窗口里缺席后端的旧行接回（见 degradedBackendsRef），
  // 再并回合成行、写状态与缓存。onopen / agents.changed / 手动刷新 / 深链共用这一条路径，
  // 状态与 localStorage 缓存因此永不分叉——「残缺列表污染缓存、重开 app 也看不到 agent」
  // 那个坑就是分头写出来的。
  const commitSessions = useCallback(
    (all: SessionRow[], authoritative = false): void => {
      const merged = mergeIncompleteSessionRows(
        sessionsRef.current,
        retainOfflineAgentSessions(sessionsRef.current, all, sessionAgentScope),
        degradedBackendsRef.current,
        (row) => backendOfSessionRows([row], row.key || "", agentOf(row.key || "")),
      );
      // Only a real sessions.list response may retire a linked placeholder.
      // agents.list can arrive first with sessionsRef (including placeholders).
      // Enrich after merging: a new/forked/linked session can be absent from
      // sessions.list until its first turn, but still belongs to the same agent.
      const named = applyChatSessionAgentNames(
        mergeSynthetic(merged, authoritative ? all : undefined),
        agentNamesRef.current,
        sessionsRef.current,
      );
      if (authoritative) {
        // Only an actual replacement in the same backend and Agent can inherit
        // a placeholder's input. Deletion and an incomplete listing cannot.
        const retired = retiredMainDrafts.current;
        const previousMain = sessionsRef.current.filter(row => row.agentOffline && row.key === `agent:${agentOf(row.key)}:main`);
        if (previousMain.length || retired.size) {
          const keys = new Set(named.map(row => row.key));
          const owners = new Set(named.map(sessionAgentScope));
          for (const [scope, source] of retired) {
            if (!owners.has(scope) || keys.has(source)) retired.delete(scope);
          }
          for (const row of previousMain) {
            const scope = sessionAgentScope(row);
            if (!keys.has(row.key) && owners.has(scope)) retired.set(scope, row.key);
          }
        }
      }
      sessionsRef.current = named;
      setSessions(named);
      writeSessionCache(named);
    },
    [mergeSynthetic],
  );

  // 深链入口可能指向尚未出现在 sessions.list 的会话。先补一条合成行，保证 active
  // 能解析到目标；后续服务端列表收录该 key 时，mergeSynthetic 会自动移除合成副本。
  const ensureSessionRow = useCallback((
    rawKey: string,
    updatedAt?: number | null,
    seed?: Partial<SessionRow>,
  ): void => {
    const key = String(rawKey || "").trim();
    if (!key) return;
    // 先同步登记，再排队更新 React state：即使本地缓存当前已有该行，紧随其后的
    // sessions.list 整体刷新也会通过 mergeSynthetic 把目标并回去。
    const existing = syntheticRowsRef.current.get(key);
    const [row] = applyChatSessionAgentNames<SessionRow>([{
      ...(existing ?? {}),
      ...(seed ?? {}),
      key,
      ...(updatedAt != null ? { updatedAt } : {}),
    }], agentNamesRef.current, sessionsRef.current);
    syntheticRowsRef.current.set(key, row);
    // Global search can jump across backends. Seed the ownership row into the
    // synchronous ref before openSession reads it; waiting for React's next
    // render would briefly mis-route an unknown key through the legacy fallback.
    const current = sessionsRef.current;
    const index = current.findIndex((session) => session.key === key);
    sessionsRef.current = index >= 0
      ? current.map((session, i) => (i === index ? { ...session, ...row } : session))
      : [...current, row];
    writeSessionCache(sessionsRef.current);
    setSessions((prev) => {
      const rowIndex = prev.findIndex((session) => session.key === key);
      return rowIndex >= 0
        ? prev.map((session, i) => (i === rowIndex ? { ...session, ...row } : session))
        : [...prev, row];
    });
  }, []);

  const archiveLoadingRef = useRef(false);
  const archiveGenerationRef = useRef(0);
  // 已加载的归档段（含 reset 分隔线）。归档只存在于 messages 里，而 loadHistory 成功时
  // 会用 chat.history 的结果整体替换 messages —— 活跃会话任何一次刷新（final / session.message）
  // 都会把归档静默抹掉，且 archive.status 还停在 "loaded"。把归档前缀单独记下来，每次刷新后重新贴回去。
  const archivePrefixRef = useRef<{ key: string; msgs: ChatMsg[] }>({ key: "", msgs: [] });
  const archivePagesRef = useRef<{ key: string; raw: any[]; start: number } | null>(null);
  const [localInput, setLocalInput] = useState("");
  const input = companion?.draft ?? localInput;
  const setInput = companion?.setDraft ?? setLocalInput;
  const restoredRecoveryRef = useRef<{ key: string; source: string | ChatMsg } | null>(null);
  const [startingContextRecoveries, setStartingContextRecoveries] = useState<Set<string>>(() => new Set());
  const [modelRecovery, setModelRecovery] = useState<{ key: string; tokens: number } | null>(null);
  const dismissModelRecovery = useCallback(() => setModelRecovery(null), []);
  const recoveryRequiredTokens = modelRecovery?.key === activeKey ? modelRecovery?.tokens : undefined;
  const [sending, setSending] = useState(false);
  // 待发队列（per-session，R357）：ref 为唯一真相（事件回调同步读写），queueTick 只负责
  // 触发渲染——liveToolsRef 同款模式。刷新即丢，与输入框草稿同命（有意不持久化：
  // localStorage 会带来「重开 app 旧队列复活自动发送」的风险）。
  const sendQueueRef = useRef<Map<string, QueuedMsg[]>>(new Map());
  const telemetrySends = useTelemetryOperations();
  const optimisticHistoryRef = useRef(createOptimisticChatHistory<ChatMsg>());
  const localSlashHistoryRef = useRef(createChatSlashHistory<ChatMsg>());
  const openclawPreamblesRef = useRef(createOpenClawPreambles<ChatMsg>(item => ({
    role: "assistant", parts: [{ type: "text", text: item.text }], ts: item.ts,
    activityRunId: item.runId, openclawPreambleKey: item.key, openclawLivePreamble: true, keepLiveLayout: true,
  })));
  const [queueTick, setQueueTick] = useState(0);
  // Only an authoritative non-admission can release this in-memory payload for
  // another send. Historical operation records never persist a replay payload.
  const pendingSendDraftRef = useRef<Map<string, { key: string; text: string; atts: ChatAttachment[];
    isSlash: SlashSend; displayText: string; recoveryRetry: boolean }>>(new Map());
  const acceptTrackedSend = (key: string, idem: string) => {
    const entry = readPendingTrackedSends().find(item => item.key === key && item.idem === idem);
    if (!entry) return false;
    pendingSendDraftRef.current.delete(`${key}\0${idem}`);
    pendingChatSendStore.accepted(key, idem);
    return true;
  };
  const restoreSendDraft = (key: string, text: string, atts: ChatAttachment[], isSlash: SlashSend = false) => {
    if (isSlash === "button") return;
    text = restoreExcerptDraft(key, text);
    if (activeKeyRef.current === key) {
      if (text) setInput(current => current.trim() ? `${text}\n${current}` : text);
      if (atts.length) setComposerAttachments(current => [...atts, ...current]);
    } else {
      if (text) {
        const current = draftsRef.current.get(key) || "";
        draftsRef.current.set(key, current.trim() ? `${text}\n${current}` : text);
      }
      if (atts.length) attachmentDraftsRef.current.set(key, [...atts, ...(attachmentDraftsRef.current.get(key) ?? [])]);
    }
  };
  const restoreRejectedSend = (runId: string, key: string) => {
    optimisticHistoryRef.current.forget(key, runId);
    const pendingSend = pendingSendDraftRef.current.get(`${key}\0${runId}`);
    if (!pendingSend) return false;
    pendingSendDraftRef.current.delete(`${key}\0${runId}`);
    restoreSendDraft(key, pendingSend.text, pendingSend.atts, pendingSend.isSlash);
    updateSessionMessages(key, current => current.filter(message => message.localSendId !== runId));
    return true;
  };
  // markInFlight 是 useCallback([])，经 ref 转接拿到最新 flushQueue（sendChatMessageRef 同款）。
  const flushQueueRef = useRef<((key: string) => void) | null>(null);
  // Reactive mirror of inFlightRef so the live-status dots (header + agent list)
  // re-render the moment a turn starts/ends. inFlightRef stays the synchronous
  // source of truth; markInFlight keeps both in lock-step.
  const [runningKeys, setRunningKeys] = useState<Set<string>>(new Set());
  const [verificationKeys, setVerificationKeys] = useState<Set<string>>(
    () => new Set(readPendingTrackedSends().map((entry) => entry.key)));
  const [runWaitBySession, setRunWaitBySession] = useState<Record<string, ChatRunWaitState>>({});
  const runStatusBySessionRef = useRef<Map<string, string>>(new Map());
  const steerBySessionRef = useRef(new Map<string, { runId: string; steer: boolean }>());
  const observedRunBySessionRef = useRef<Map<string, string>>(new Map());
  const sendObservationEpochRef = useRef<Map<string, number>>(new Map());
  const pendingReceiptReadsRef = useRef(new Map<string, number>());
  const terminalObservedSendRef = useRef<Map<string, { operationId: string; backendId: string; agentId: string;
    attempts: number; timer: ReturnType<typeof setTimeout> | null }>>(new Map(
      readPendingTrackedSends().filter(entry => entry.terminalObserved && entry.backendId).map(entry =>
        [entry.key, { operationId: entry.idem, backendId: entry.backendId!, agentId: agentOf(entry.key), attempts: 0, timer: null }] as const)));
  const verifyTrackedSendRef = useRef<((key?: string) => Promise<void>) | null>(null);
  useEffect(() => () => {
    for (const entry of terminalObservedSendRef.current.values()) if (entry.timer) clearTimeout(entry.timer);
    terminalObservedSendRef.current.clear();
  }, []);

  // Last send per session (text + idempotencyKey + timestamp), for double-fire
  // dedup. A reconnect clears inFlightRef mid-turn (see ws onopen), so the composer
  // unlocks while the gateway turn is still alive; a re-fire then sends the SAME
  // composed message again with a fresh idempotencyKey and the gateway appends two
  // identical user turns. Reusing the key inside DUP_SEND_WINDOW_MS lets the gateway
  // collapse the duplicate (findTranscriptMessageByIdempotencyKey) into one.
  const recentSendRef = useRef<Map<string, { text: string; idem: string; at: number; modelKey?: string }>>(new Map());
  const inFlightModelRef = useRef(new Map<string, string>());
  const markInFlight = useCallback((key: string, on: boolean) => {
    // Terminal observation ends the generation UI, while the persisted pending
    // record still blocks every send/queue path until its exact receipt settles.
    const terminal = terminalObservedSendRef.current.get(key);
    const sameTerminal = terminal && terminal.backendId === backendOfSession(key)
      && terminal.agentId === agentOf(key) && readPendingTrackedSends().some(entry => entry.key === key
        && entry.idem === terminal.operationId && entry.backendId === terminal.backendId);
    const pending = readPendingTrackedSends().find(entry => entry.key === key);
    // A persisted terminal observation only closes generation controls. It
    // neither proves completion nor permits a send; the pending record remains.
    const keepVerification = sameTerminal || pending?.terminalObserved === true
      || (!!pending?.backendId && pending.backendId !== backendOfSession(key));
    on = !keepVerification && (on || hasPendingTrackedSend(key) || nativeStopsRef.current.has(key));
    if (!on) setRunWaitBySession((previous) => {
      if (!previous[key]) return previous;
      const next = { ...previous }; delete next[key]; return next;
    });
    if (on) inFlightRef.current.add(key);
    else {
      inFlightRef.current.delete(key);
      interactiveRunsRef.current.delete(key);
      if (!keepVerification) runStatusBySessionRef.current.delete(key);
      steerBySessionRef.current.delete(key);
      // R342:回合已终结（final / error / aborted / chat.send reject）→ 同一句再发是
      // **用户主动重试**，不是双触发，必须换新 idempotencyKey。留着这条记录的话，重试
      // 会复用失败那次的 key，而网关把 chat.send 的结果（含失败）按 key 缓存 5 分钟
      // （server-maintenance 的 `now - ts > 3e5` 清理），直接回放上次的错误、根本不起新
      // run——连刚切好的模型都不会被用到。而重试分支既不画气泡也不报错（catch 吞掉），
      // 于是界面对每次回车毫无反应。注意：reconnect 那条路径是直接清 inFlightRef、绕开
      // 这里的（见 ws onopen），所以「重连后重发」的折叠保护不受影响。
      recentSendRef.current.delete(key);
      inFlightModelRef.current.delete(key);
      // 回合终结（final/error/aborted/send-reject 全路径收敛于此）→ 延迟补发该会话的
      // 待发队首。用户定案：无论回合怎么终结都链式续发。flush 自校验（活跃会话/不
      // inFlight/队列非空）。reconnect 直清 inFlightRef 不走这里——故意不自动补发
      // （网关轮次可能还活着），滞留队列等用户下次回车时保序恢复。
      setTimeout(() => flushQueueRef.current?.(key), QUEUE_FLUSH_DELAY_MS);
    }
    setRunningKeys(new Set(inFlightRef.current));
  }, []);
  const clearNativeStop = useCallback((target: PendingNativeChatStop) => {
    if (nativeStopsRef.current.get(target.key) !== target) return false;
    pendingNativeChatStopStore.forget(target.key);
    const next = new Map(nativeStopsRef.current);
    next.delete(target.key);
    nativeStopsRef.current = next;
    setPendingNativeStops(next);
    return true;
  }, []);
  // Last real (non-heartbeat) message preview per NON-active agent's rep session key
  // (left-list sub-line). Captured by the deep heartbeat-filtering scan that also seeds
  // realTimes; the ACTIVE agent uses `activeRealPreview` from the live thread instead.
  const [previews, setPreviews] = useState<Record<string, string>>({});
  // 行时间显示用：previews 文本所属那条消息的时间戳（= 线程底部可见的最后一条，错误泡也算），
  // 与副标题永远说同一条消息；排序仍走 rank（真实对话口径），显示与排序职责拆开。
  const [previewTimes, setPreviewTimes] = useState<Record<string, number>>({});
  const canonicalPreviewTimesRef = useRef<Record<string, number>>({});
  const recordHistoryPreview = useCallback((key: string, msgs: ChatMsg[]) => {
    const preview = latestHistoryPreview(msgs);
    if (preview.ts < (canonicalPreviewTimesRef.current[key] ?? 0)) return;
    canonicalPreviewTimesRef.current[key] = preview.ts;
    setPreviews(prev => prev[key] === preview.text ? prev : { ...prev, [key]: preview.text });
    if (preview.ts > 0) setPreviewTimes(prev => prev[key] === preview.ts ? prev : { ...prev, [key]: preview.ts });
  }, []);
  // Agents whose `:main` true last-activity we've already probed this mount (so the
  // most-recent landing isn't fooled by main's stale sessions.list updatedAt). See
  // the probe effect below.
  const mainActivityProbedRef = useRef<Set<string>>(new Set());
  // Per-session last REAL (non-heartbeat) message time for the agent-row time + sort, so an
  // idle-but-heartbeating agent shows its true last-chat time instead of being pinned to the top.
  // Seeded once per non-active rep by a deeper scan (heartbeat acks run deep); opening
  // history and receiving real replies also write the per-session time. See the probe below.
  const [realTimes, setRealTimes] = useState<Record<string, number>>(() => readActivity());
  // 「窗口内没扫到真实消息」时的上界（该会话的真实活动早于此时间）：心跳刷屏的会话 150/1000 条
  // 窗口可能全是机械段，没有上界就只能落到被心跳抬高的 updatedAt（→ 弹顶）。仅内存；取扫过的
  // 最早记录时间（min-write 保留最紧的界）；精确值（realTimes）优先于它。
  const [realTimeBounds, setRealTimeBounds] = useState<Record<string, number>>({});
  const realTimeFetchedRef = useRef<Map<string, number>>(new Map());
  // Unread is independent of sidebar ranking and of the Agent's selected session.
  const { state: unreadState, update: setUnreadState, ready: unreadReady, loading: unreadLoading } = useChatUnread();
  // Freeze the read watermark at navigation, before rendering can acknowledge it.
  const unreadLandingRef = useRef<{ key: string; after: number; pending: boolean; confirmed: boolean } | null>(null);
  const unreadReadyRef = useRef(unreadReady);
  unreadReadyRef.current = unreadReady;
  const [unreadAnchor, setUnreadAnchor] = useState<{ key: string; messageId: string | null; pending: boolean } | null>(null);
  const unreadScrollCleanupRef = useRef<(() => void) | null>(null);
  // Filled by the shared projection below before layout effects run.
  const unreadStateRef = useRef(unreadState);
  unreadStateRef.current = unreadState;
  const observeReply = useCallback((key: string, at: number) => {
    if (inFlightRef.current.has(key) || isSessionReplyPending(sessionsRef.current.find(row => row.key === key))) return false;
    setUnreadState(prev => observeSessionReply(prev, key, at));
    return true;
  }, []);
  const [error, setError] = useState<string | { sessionKey: string; message: string; stopFailed?: true } | null>(null);
  const [backendModels, setModels] = useState<UnifiedModel[]>([]);
  const [backendModelsLoading, setModelsLoading] = useState(false);
  const [backendModelsError, setModelsError] = useState(false);
  // Which backend the current `models` belong to, so an agent switch can clear a
  // stale other-backend list before the new fetch lands (avoids cross-backend bleed).
  const modelsBackendRef = useRef<string>("");
  const refreshActiveModelsRef = useRef<(() => Promise<void>) | null>(null);
  const activeModelsBackend = activeKey ? backendOfSession(activeKey) : "";
  const activeModelsAgentId = activeKey ? agentOf(activeKey) : "";
  const runtimeModelsBackend = activeModelsBackend;
  const usesRuntimeModelPicker = chatBackendDescriptors.get(runtimeModelsBackend)?.surfaces.sessionRuntimeSwitch === true;
  // Backend recovery can leave the browser's Proxy socket open. Retire its old
  // catalog on a ready event independently of attachment-capability retries.
  const [runtimeModelsEpoch, setRuntimeModelsEpoch] = useState(0);
  const usesAgentCatalog = usesAgentModelCatalog(chatBackendDescriptors, activeModelsBackend);
  const agentModelCatalog = useAgentModelCatalog(activeModelsBackend, activeModelsAgentId, {
    enabled: usesAgentCatalog, connected,
    reloadToken: runtimeModelsEpoch,
  });
  const models = usesAgentCatalog ? agentModelCatalog.models : backendModels;
  const modelsLoading = usesAgentCatalog ? agentModelCatalog.loading : backendModelsLoading;
  const modelsError = usesAgentCatalog ? !!agentModelCatalog.error : backendModelsError;
  const runtimeModels = useSessionRuntimeModels(runtimeModelsBackend, activeKey ? agentOf(activeKey) : "",
    activeKey, usesRuntimeModelPicker,
    connected && (connectedBackends === null || connectedBackends.has(runtimeModelsBackend)), runtimeModelsEpoch);
  const runtimeModelsRef = useRef({ key: activeKey, data: runtimeModels.data });
  const composerChoice = runtimeComposerChoice(runtimeModels.data, runtimeModels.pendingModel);
  const requireComposerModel = (expectedModel: ComposerModelSelection | undefined) => {
    const activeRow = sessionsRef.current.find(row => row.key === activeKey);
    const activeCapsForCheck = activeKey ? capabilitiesForSession(activeKey) : undefined;
    const hasConfiguredModel = Boolean(composerChoice.model || runtimeModels.data?.selection.model || activeRow?.model);
    if (!requiresExplicitComposerModel(activeCapsForCheck, usesRuntimeModelPicker, hasConfiguredModel) || expectedModel) return true;
    const notice = { text: t("chat.selectCodexModelBeforeSend"), kind: "error" as const };
    setToast(notice);
    setTimeout(() => setToast(current => current === notice ? null : current), 3200);
    void runtimeModels.refresh();
    return false;
  };
  runtimeModelsRef.current = { key: activeKey, data: runtimeModels.data };
  const canSendActiveSession = (key: string | null | undefined): boolean => {
    if (!key || !isChatAgentListed(agentRoster, backendOfSession(key), agentOf(key))) return false;
    const row = sessionsRef.current.find(session => session.key === key);
    if (row?.agentOffline || agentConnectionState(backendOfSession(key), agentOf(key))) return false;
    if (row?.source === "codex-desktop" && row.codexDesktopWriter?.state === "busy") return false;
    const catalog = key === activeKey && runtimeModels.confirmed ? runtimeModels.data : undefined;
    return canSendSessionByReadiness(key, {
      backendOfSession, agentOfSession: agentOf, readyAgentIds, connected, connectedBackends, disabledBackends,
      sessionRuntimeReady: chatBackendDescriptors.get(backendOfSession(key))?.surfaces.sessionRuntimeSwitch
        ? sessionRuntimeReadiness(catalog, row?.runtime) : undefined,
    });
  };
  const sendController = createSendController(canSendActiveSession);
  const sendControllerRef = useRef<ChatSendController>(sendController);
  sendControllerRef.current = sendController;
  const refreshModelMenu = useCallback(() => {
    if (usesRuntimeModelPicker) void runtimeModels.refreshIfStale();
    else void refreshActiveModelsRef.current?.().catch(() => {});
  }, [usesRuntimeModelPicker, runtimeModels.refreshIfStale]);
  // Learned xhigh support keyed by `provider:model` (see the probe effect below).
  const [xhighOk, setXhighOk] = useState<Record<string, boolean>>({});
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const attachmentDraftsRef = useRef<Map<string, ChatAttachment[]>>(new Map());
  const setComposerAttachments = (
    update: ChatAttachment[] | ((current: ChatAttachment[]) => ChatAttachment[]),
  ) => {
    const next = typeof update === "function" ? update(attachmentsRef.current) : update;
    attachmentsRef.current = next;
    setAttachments(next);
  };
  // 聊天面能力（附件种类/上限）按 agent 缓存；ref 供事件回调读取最新值。
  const [chatCaps, setChatCaps] = useState<Record<string, ChatCapabilities>>({});
  // Background tasks dispatched from the open chat; reloaded on Service changes.
  const [backgroundTasks, setBackgroundTasks] = useState<{ key: string; tasks: BackgroundTask[] } | null>(null);
  const [liveReports, setLiveReports] = useState<{ key: string; reports: ReturnType<typeof inputReports> } | null>(null);
  const [answeringInput, setAnsweringInput] = useState<{ key: string; pair: string } | null>(null);
  const [backgroundRevision, setBackgroundRevision] = useState(0);
  const [backgroundPoll, setBackgroundPoll] = useState(0);
  const [backgroundApprovalRevision, setBackgroundApprovalRevision] = useState(0);
  const [backgroundApprovals, setBackgroundApprovals] = useState(() => new Map<string, string>());
  const [newSideChat, setNewSideChat] = useState<{ key: string; selection: ChatSelectionAnchor; text: string } | null>(null);
  const [openBackgroundTask, setOpenBackgroundTask] = useState<{ key: string; taskId: string; sideChat?: boolean } | null>(null);
  const report = useChatReport(!activeGroupId && !companion ? activeKey : null);
  const taskReport = useChatReport(activeKey && openBackgroundTask?.key === activeKey
    ? JSON.stringify(["backgroundChat", activeKey, openBackgroundTask.taskId]) : null);
  // Portal the one live thread only after session ownership and the history
  // switch agree. Never flash the previous conversation in a new document.
  const [createdReportChat, setCreatedReportChat] = useState<{ host: PinnedReportHost; key: string }>();
  const [creatingReportChat, setCreatingReportChat] = useState(false);
  const replacementKey = pinnedReport && `shoggoth.reportChat.v1:${pinnedReport.backendId}:${pinnedReport.agentId}:${pinnedReport.pageId}`;
  const savedReportKey = useMemo(() => {
    if (!replacementKey) return null;
    try { return localStorage.getItem(replacementKey); } catch { return null; }
  }, [replacementKey, pinnedReport]);
  const createdKey = createdReportChat && createdReportChat.host === pinnedReport ? createdReportChat.key : null;
  const [checkedReport, setCheckedReport] = useState<PinnedReportHost | null>(null);
  const reportSessionKey = (key?: string | null) => key && pinnedReport && listLive ? sessions.find(row => row.key === key
    && row.backendId === pinnedReport.backendId && agentOf(row.key) === pinnedReport.agentId
    && !row.agentOffline && !groupInternalKeys.has(row.key))?.key : undefined;
  const originalKey = reportSessionKey(pinnedReport?.sessionKey);
  const needsReportRefresh = !!pinnedReport?.sessionKey && !originalKey && checkedReport !== pinnedReport;
  const pinnedKey = originalKey ?? (!needsReportRefresh ? reportSessionKey(createdKey ?? savedReportKey) : undefined);
  const pinned = pinnedReport && pinnedKey && activeKey === pinnedKey && !activeGroupId
    ? { ...pinnedReport, sessionKey: pinnedKey, eventId: pinnedKey === pinnedReport.sessionKey ? pinnedReport.eventId : undefined }
    : undefined;
  const inReport = !!report.current || !!pinned;
  const viewingPinnedChat = !!pinned && report.expanded && newSideChat?.key !== activeKey && openBackgroundTask?.key !== activeKey;
  // Suppress the viewed session immediately, including during history loading.
  // Read acknowledgements below still require focused, authoritative content.
  const viewedSessionKey = (shouldRefreshChatAvatars(routerLocation.pathname) || viewingPinnedChat) && !activeGroupId ? activeKey : null;
  const showSessionUnread = useCallback((row: SessionRow) => unreadReady && row.key !== viewedSessionKey
    && !runningKeys.has(row.key) && !isSessionReplyPending(row)
    && supportsSessionUnread(row.key, row.kind) && hasUnreadReply(unreadState, row.key, row.kind),
  [unreadReady, viewedSessionKey, runningKeys, unreadState]);
  useEffect(() => {
    const markVisible = () => {
      if (!unreadReady || !viewedSessionKey || !activeKey || !historyVisible || !historyLoaded || unreadLandingRef.current?.pending || document.visibilityState === "hidden" || !document.hasFocus()) return;
      // Live frames may carry a proxy emission clock. Only acknowledge through a
      // canonical reply that is also covered by the visible history/stream.
      const through = Math.min(latestUnreadReplyTime(activeKey, messages), unreadState.replies[activeKey] ?? 0);
      setUnreadState(prev => readSessionThrough(prev, activeKey, through, sessionsRef.current.find(row => row.key === activeKey)?.kind));
    };
    markVisible();
    window.addEventListener("focus", markVisible);
    document.addEventListener("visibilitychange", markVisible);
    return () => {
      window.removeEventListener("focus", markVisible);
      document.removeEventListener("visibilitychange", markVisible);
    };
  }, [unreadReady, activeKey, viewedSessionKey, historyVisible, historyLoaded, messages, unreadState.replies, unreadAnchor]);
  const normalComposer = !immersive || inReport;
  immersiveRef.current = !normalComposer;
  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    listBackgroundTaskApprovals(controller.signal).then(({ approvals }) => {
      if (controller.signal.aborted || !Array.isArray(approvals)) return;
      const bySession = new Map<string, string>();
      for (const { sessionKey, taskId } of approvals) if (!bySession.has(sessionKey)) bySession.set(sessionKey, taskId);
      setBackgroundApprovals(bySession);
    }).catch(() => {});
    return () => controller.abort();
  }, [connected, backgroundApprovalRevision]);
  const chatCapsRef = useRef(chatCaps);
  chatCapsRef.current = chatCaps;
  const capabilitiesForSession = useCallback((key: string) => runtimeModelsRef.current.key === key && runtimeModelsRef.current.data
    ? runtimeModelsRef.current.data.capabilities : chatCapsRef.current[agentOf(key)], []);
  // 服务端斜杠目录按 session 隔离：Grok/Claude 的目录可能由当前工作区、skills
  // 与会话状态动态决定，不能按 agentId 跨会话复用。
  const [slashCatalogStore] = useState(() => new SlashCatalogStore(listSlashCommands));
  const slashCatalogs = useSyncExternalStore(slashCatalogStore.subscribe, slashCatalogStore.getSnapshot);
  // 能力拉取的重试世代：后端就绪广播（agents.changed）时 +1，让首个打开的 agent
  // 在启动竞态里失败后能自动重取——否则 composer 会一直停在 image-only 基线，
  // 用户只有切走再切回才会恢复（真机症状：打开就选中的那个 agent 不能选多格式）。
  const [capsEpoch, setCapsEpoch] = useState(0);
  // 拉取失败的自动补偿：后端重启窗口里切过去的 agent 收不到 agents.changed
  // （广播早于切换），只能自己退避重试。每 agent 最多 3 次，成功即停。
  const capsRetryRef = useRef<Record<string, number>>({});
  const [listening, setListening] = useState(false);
  const [toast, setToast] = useState<ChatToastNotice | null>(null);
  useEffect(() => {
    if (toast?.kind !== "error") return;
    // Some failure paths have no local timer. Every error still expires, while
    // existing shorter timers and long-running pending notices keep their policy.
    const timer = window.setTimeout(() => setToast((current) => current === toast ? null : current), 7000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const [agentHeaderPanel, setAgentHeaderPanel] = useState<{ scope: string; kind: ChatAgentPanelKind } | null>(null);
  const [agentHeaderPanelMounted, setAgentHeaderPanelMounted] = useState(false);
  useEffect(() => {
    if (agentHeaderPanel) setAgentHeaderPanelMounted(true);
  }, [agentHeaderPanel]);
  const [agentHeaderInstant, setAgentHeaderInstant] = useState(false);
  const agentHeaderTriggerRef = useRef<HTMLButtonElement | null>(null);
  const agentAvatarBackRef = useRef<HTMLButtonElement>(null);
  const [agentAvatarSaving, setAgentAvatarSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const immersiveModelButtonRef = useRef<HTMLButtonElement>(null);
  const mainComposerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = companion?.inputRef ?? mainComposerRef;
  const preparingSecretInputRef = useRef(new Set<string>());
  // Always points at the latest sendChatMessage, so a widget's sendPrompt (wired
  // once at mount) forwards through the current closure rather than a stale one.
  const sendChatMessageRef = useRef<((text: string, atts: ChatAttachment[], isSlash?: boolean, displayText?: string,
    recoveryRetry?: boolean, telemetrySource?: "new" | TelemetryOperation | null) => Promise<void>) | null>(null);
  const recognitionRef = useRef<any>(null);
  // Watchdog timers, per session, for a slash command sent as a chat message: if the
  // backend streams no reply within the window, clear the stuck pending/sending state.
  const slashWatchdogRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const gatewayCompactions = useRef(new Set<string>());
  // Sessions whose history should be re-fetched once their current turn finalizes —
  // used by /new and /reset, which reset the session IN PLACE (same key, server
  // history wiped), so the UI must resync instead of keeping the pre-reset messages.
  const reloadOnFinalRef = useRef<Set<string>>(new Set());
  // Live tool-call entries per session, accumulated from the gateway's streamed
  // `agent`/`session.tool` lifecycle events and rendered as cards on the in-flight
  // assistant bubble. Cleared when the turn starts/ends (history then owns them).
  const liveToolsRef = useRef<Map<string, ToolEntry[]>>(new Map());
  // Per-session accumulated streamed reasoning (Hermes acp agent_thought_chunk),
  // rendered as a live thinking part on the pending assistant until the turn settles.
  const pendingThinkingRef = useRef<Map<string, string>>(new Map());
  // Raw runtime text is cumulative within one output item. A successful steer
  // snapshots it so the next local bubble renders only the post-steer suffix.
  const liveTextRef = useRef<Map<string, string>>(new Map());
  const steerTextBaselineRef = useRef<Map<string, string>>(new Map());
  // Session-scoped plan snapshots feed the composer dock, independently of the thread.
  const pendingPlanRef = useRef<Map<string, PlanEntry[]>>(new Map());
  const [expandedPlans, setExpandedPlans] = useState<Record<string, boolean>>({});
  // Local presentation only. A durable card survives turns/revisions; a runtime
  // plan belongs to its transcript turn. Neither choice writes to the backend.
  const [dismissedPlans, setDismissedPlans] = useState<Record<string, string>>({});
  const planLifetimesRef = useRef(new Map<string, number>());
  const restoreDismissedPlan = useCallback((key: string, source: "progress" | "turn") => {
    const lifetimeKey = `${source}:${key}`;
    planLifetimesRef.current.set(lifetimeKey, (planLifetimesRef.current.get(lifetimeKey) ?? 0) + 1);
    setDismissedPlans(previous => {
      if (!previous[key]?.startsWith(`${source}:`)) return previous;
      const next = { ...previous }; delete next[key]; return next;
    });
  }, []);
  // Blocking agent prompts (approval/clarify/sudo/secret cards) per session —
  // pushed by `chat` state:"prompt", answered via chat.respond, cleared on
  // final/error/expire.
  const pendingPromptsRef = useRef<Map<string, ChatPromptEntry[]>>(new Map());
  const steeringCapabilitiesForSession = (key: string) => {
    const reported = steerBySessionRef.current.get(key);
    if (reported && reported.runId === observedNativeRunBySessionRef.current.get(key)) return reported;
    if (chatBackendDescriptors.get(backendOfSession(key))?.surfaces.sessionRuntimeSwitch)
      return runtimeModelsRef.current.key === key ? runtimeModelsRef.current.data?.capabilities : undefined;
    return capabilitiesForSession(key);
  };
  const canSteerSession = (key: string, attachmentCount: number, expected = composerChoice.expectedModel) => {
    if (!inFlightRef.current.has(key) || nativeStopsRef.current.has(key)
      || chatPromptAttentionOf(pendingPromptsRef.current.get(key) ?? [])) return false;
    if ((expected || inFlightModelRef.current.has(key)) && inFlightModelRef.current.get(key) !== JSON.stringify(expected)) return false;
    return canSteerActiveChat(steeringCapabilitiesForSession(key), runStatusBySessionRef.current.get(key), attachmentCount);
  };
  // Reactive projection of pendingPromptsRef for the left agent list. The ref
  // remains the synchronous source used by stream rendering; this map only
  // makes pending approval/input visible even when its session is not active.
  const [promptAttentionByKey, setPromptAttentionByKey] = useState<Record<string, ChatPromptAttention>>({});
  // Detached runs share the original conversation but never take over its
  // live turn, its cancellation control, or a foreground approval.
  const [watchPrompts, setWatchPrompts] = useState<Array<InteractiveRequestV1 & { id: string; sessionKey: string }>>([]);
  const attentionByKey = useMemo(() => {
    if (!watchPrompts.length) return promptAttentionByKey;
    const attention = { ...promptAttentionByKey };
    for (const entry of watchPrompts) {
      if (attention[entry.sessionKey] !== "approval") attention[entry.sessionKey] = entry.fields.length ? "input" : "approval";
    }
    return attention;
  }, [promptAttentionByKey, watchPrompts]);
  const replacePendingPrompts = useCallback((sessionKey: string, entries: ChatPromptEntry[]) => {
    if (entries.length) pendingPromptsRef.current.set(sessionKey, entries);
    else pendingPromptsRef.current.delete(sessionKey);
    const attention = chatPromptAttentionOf(entries);
    setPromptAttentionByKey((previous) => {
      if (attention ? previous[sessionKey] === attention : previous[sessionKey] === undefined) return previous;
      const next = { ...previous };
      if (attention) next[sessionKey] = attention;
      else delete next[sessionKey];
      return next;
    });
  }, []);
  // A question.list recovery must not overwrite a newer live requested/resolved
  // event that arrived while its RPC was in flight.
  const questionEventEpochRef = useRef(0);
  // R339 直播时间线:per-session 当前回合的 reducer 状态(与上面三个 live 容器平行,
  // 不替代它们——immersive 派生仍读 parts)。final/error/aborted 时把过程步骤留档到
  // lastTurnStepsRef,供 reload 后最近一轮的降级时间线 stitch 回富数据(耗时/相位)。
  const liveTimelinesRef = useRef<Map<string, NativeTurnTimeline>>(new Map());
  const nextActivityId = useRef(0);
  const lastTurnStepsRef = useRef<Map<string, TurnStep[]>>(new Map());
  const timelineFeed = useCallback((sk: string, ev: TurnEvent, nativeRunId?: string, receivedAt = Date.now()) => {
    const map = liveTimelinesRef.current;
    let tl = map.get(sk);
    const terminal = ev.kind === "final" || ev.kind === "error" || ev.kind === "aborted";
    // 上一轮已终结、又来了新事件 → 新回合从零开始(外部发起的 turn 没有 user 事件)。
    if (!tl || ((tl.status === "done" || tl.status === "error") && !terminal)
      || (nativeRunId && tl.nativeRunId && nativeRunId !== tl.nativeRunId)) {
      tl = createTimeline();
      if (!terminal && stoppedScrollKeyRef.current === sk) stoppedScrollKeyRef.current = null;
    }
    const previous = tl;
    const timing = tl.timing ?? (ev.kind === "user" || ev.kind === "accepted" ? { startedAt: receivedAt } : undefined);
    tl = { ...reduceTimeline(tl, ev, performance.now()), nativeRunId: nativeRunId ?? tl.nativeRunId,
      activityId: tl.activityId ?? ++nextActivityId.current,
      timing: terminal && timing && timing.finishedAt == null ? { ...timing, finishedAt: receivedAt } : timing };
    map.set(sk, tl);
    const timeline = tl;
    setTimelineModal(current => current?.sessionKey === sk && current.timeline === previous
      ? { ...current, timeline } : current);
    if (!tl.nativeRunId && (tl.status === "done" || tl.status === "error") && tl.steps.some((s) => s.kind === "tool" || s.kind === "thinking")) {
      lastTurnStepsRef.current.set(sk, tl.steps);
    }
  }, []);
  // Turn-complete 后 300ms 合并重拉会话列表（官方桌面同款节流）：接住异步自动
  // 命名的新标题与刚落库的新会话行。
  const sessionsRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 同款节流，用于 session.message 触发的活跃会话历史重拉（见该处注释）。
  const historyRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 合并窗口内最后一个真的收到过 session.message 的会话（开火时的重拉目标）。
  const historyRefreshKeyRef = useRef<string | null>(null);

  // Slash-command palette: open while the composer holds "/partial" (no space yet).
  // Selecting fills the composer with "/<name> "; on submit, recognized commands run
  // via dispatchSlash (OpenClaw = client-side RPC / local render, Hermes = sent as a
  // message for its ACP adapter to intercept).
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashItems, setSlashItems] = useState<SlashCommand[]>([]);
  const [slashIndex, setSlashIndex] = useState(0);

  // Single page-level search entry for direct sessions and public group messages.
  // The modal owns no message filtering state, so closing it cannot leave the
  // active thread invisibly filtered.
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [globalSearchQuery, setGlobalSearchQuery] = useState("");
  const [globalSearch, setGlobalSearch] = useState<{
    status: "idle" | "loading" | "done" | "error";
    data: GlobalChatSearchResult<GlobalChatSearchHit | GlobalGroupChatSearchHit> | null;
    loadingMore: boolean;
    loadMoreError: boolean;
  }>({ status: "idle", data: null, loadingMore: false, loadMoreError: false });
  const globalSearchResultsRef = useRef<HTMLDivElement | null>(null);
  const globalSearchSentinelRef = useRef<HTMLDivElement | null>(null);
  const globalSearchMoreAbortRef = useRef<AbortController | null>(null);
  const globalSearchTokenRef = useRef(0);
  const [pendingSearchJump, setPendingSearchJump] = useState<PendingSearchJump | null>(null);
  const searchJumpInActiveSession = pendingSearchJump?.key === activeKey;
  const pendingSearchJumpKeyRef = useRef<string | null>(null);
  const searchJumpTokenRef = useRef(0);
  const searchJumpRequestTokenRef = useRef<number | null>(null);
  const searchHistoryWindowKeyRef = useRef<string | null>(null);
  const clearLocatedMessageRef = useRef<(() => void) | null>(null);
  // Auto-stick depends on proximity to the bottom; the jump pill independently
  // depends on whether any part of the latest rendered message is visible.
  const [showJump, setShowJump] = useState(false);
  const atBottomRef = useRef(true);
  // Only an explicit Stop freezes this session. Normal completion and late
  // reports still follow the reader up to the first reply's top boundary.
  const stoppedScrollKeyRef = useRef<string | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const settledKeyRef = useRef<string | null>(null);
  const latestMessagePartsRef = useRef<Element[]>([]);
  const lastScrolledSendSeqRef = useRef(sendSeq);
  const replyScroll = useRef(new ChatReplyScroll()).current;
  const beginReplyTurn = (key: string) => {
    const sequence = ++nextSendSeq.current;
    replyTurns.set(key, { sequence });
    if (activeKeyRef.current === key) {
      setSendSeq(sequence);
      if (inReport) report.setExpanded(true);
    }
  };
  const forgetReplyTurn = useCallback((key: string) => {
    replyTurns.delete(key);
    if (activeKeyRef.current !== key) return;
    setSendSeq(0);
    replyScroll.reset();
  }, [replyScroll, replyTurns]);
  // Per-session composer drafts: switching agents preserves the half-typed message.
  const inputRef = useRef("");
  const draftsRef = useRef<Map<string, string>>(new Map());
  // Slash arg-picker submenu (e.g. /verbose → on|off).
  const [slashMode, setSlashMode] = useState<"command" | "args">("command");
  const [slashArgItems, setSlashArgItems] = useState<string[]>([]);
  const [slashArgCmd, setSlashArgCmd] = useState<SlashCommand | null>(null);
  // Per-session sent-input history for ↑/↓ recall.
  const histRef = useRef<Map<string, string[]>>(new Map());
  const histPosRef = useRef(-1);
  const histDraftRef = useRef("");
  // Per-session locally-hidden (deleted) + pinned message ids (persisted).
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [pinnedOnly, setPinnedOnly] = useState(false);
  // Which pinned message the single-line carousel is showing (index into pinnedList,
  // clamped at render). The quoted message shown above the composer (full visible
  // text, prepended as a `> ` blockquote on send — R152). The right-click menu.
  const [pinNavIndex, setPinNavIndex] = useState(0);
  // Quote is pinned to the session it was taken from: a quote captured in one
  // session never rides a send in another (defends the cross-session race the
  // QA round saw once — the bar already clears on switch, this closes the gap).
  const [quote, setQuote] = useState<{ key: string; text: string; media?: MessageAttachment[] } | null>(null);
  const [menu, setMenu] = useState<(ChatMessageMenuTarget & {
    pageTarget?: { key: string; part: NativePageArtifactPart };
    backgroundTask?: { key: string; taskId: string };
    continuation?: { sessionKey: string; reference: ContinuationReference } }) | null>(null);
  const [advancedProbe, setAdvancedProbe] = useState<{
    key: string;
    backendId: string;
    agentId: string;
    description: SessionAdvancedDescription;
  } | null>(null);
  const [advancedModalOpen, setAdvancedModalOpen] = useState(false);
  const advancedProbeEpochRef = useRef(0);
  const forkRequestEpochRef = useRef(0);
  const [sessionBoardProbe, setSessionBoardProbe] = useState<{
    scope: string;
    result: SessionBoardResult;
  } | null>(null);
  const [sessionBoardLoading, setSessionBoardLoading] = useState(false);
  const [sessionBoardStale, setSessionBoardStale] = useState(false);
  const [sessionBoardReload, setSessionBoardReload] = useState(0);
  const [sessionBoardMutating, setSessionBoardMutating] = useState(false);
  const [sessionBoardViewMode, setSessionBoardViewMode] = useState<SessionBoardViewMode>("chat");
  const sessionBoardProbeEpochRef = useRef(0);
  const sessionBoardMutationEpochRef = useRef(0);
  const sessionBoardMutationChainRef = useRef<Promise<void>>(Promise.resolve());
  const sessionBoardProbeRef = useRef<typeof sessionBoardProbe>(null);
  const activeSessionBoardRef = useRef<SessionBoardResult | null>(null);
  const sessionBoardStaleRef = useRef(false);
  const activeSessionBoardScopeRef = useRef("");
  const sessionBoardRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Per-message-id DOM refs so the pin carousel can scroll a message into view.
  const groupRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const send = useCallback((method: string, params: unknown) => {
    return new Promise<any>((resolve, reject) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return reject(Object.assign(new Error(tRef.current("chat.notConnected")), { requestNotSent: true }));
      const id = String(reqId.current++);
      const timer = setTimeout(() => {
        const entry = takePendingRpc(pending.current, id, ws);
        if (entry) entry.reject(Object.assign(new Error(tRef.current("chat.requestTimeout", { method })),
          { receiptUncertain: true }));
      }, 20000);
      pending.current.set(id, { socket: ws, timer, resolve, reject });
      try {
        ws.send(JSON.stringify({ type: "req", id, method, params }));
      } catch (error) {
        const entry = takePendingRpc(pending.current, id, ws);
        if (entry) entry.reject(Object.assign(error instanceof Error ? error : new Error(String(error)),
          { receiptUncertain: true }));
      }
    });
  }, []);

  const [subagentRevision, setSubagentRevision] = useState(0);
  const subagentActivity = useMemo(() => createSubagentActivity({ request: send, normalize,
    changed: () => setSubagentRevision(value => value + 1) }), [send]);
  useEffect(() => { subagentActivity.sessions(allSessions); }, [allSessions, subagentActivity]);
  useEffect(() => { subagentActivity.watch(activeKey || ""); }, [activeKey, subagentActivity]);
  const displayPromptsFor = useCallback((key: string) =>
    subagentActivity.relatedKeys(key).flatMap(owner => pendingPromptsRef.current.get(owner) || []), [subagentActivity]);

  // Metadata activity schedules refreshes; real message activity advances the
  // separate heartbeat-safe sidebar clock below.
  const bumpSession = useCallback((key: string, at: number) => {
    setSessions((prev) => {
      let touched = false;
      const next = prev.map((s) => {
        if (s.key === key && (s.updatedAt ?? 0) < at) {
          touched = true;
          return { ...s, updatedAt: at };
        }
        return s;
      });
      if (!touched) return prev;
      next.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      return next;
    });
  }, []);

  const advanceRealActivity = useCallback((key: string, at: number) => {
    if (!(at > 0)) return;
    recordActivity(key, at);
    setRealTimes(previous => (previous[key] ?? 0) >= at ? previous : { ...previous, [key]: at });
    bumpSession(key, at);
  }, [bumpSession]);

  // 该 agent 行跟随的会话（手动打开 / 收到真实新消息时更新）；写穿 localStorage。
  const [chosenSessions, setChosenSessions] = useState<Record<string, string>>(() => readChosenSessions());
  const rememberChosen = useCallback((key: string) => {
    const a = agentOf(key);
    setChosenSessions((prev) => {
      if (prev[a] === key) return prev;
      const next = { ...prev, [a]: key };
      writeChosenSessions(next);
      return next;
    });
  }, []);

  // 缓存和 chat.history 共用同一条 raw → 可见消息路径，避免 Hermes 冷启动首屏与
  // 随后权威替换在附件 marker、心跳过滤或本地媒体恢复上出现两套口径。
  const prepareHistoryMessages = useCallback(async (key: string, raw: unknown[]): Promise<ChatMsg[]> => {
    const legacyCounts = new Map<string, { images: number; files: number }>();
    const rows = groupNativeUiHistory(raw).map(row => {
      const message = normalize(row);
      // Native transcript attachments are complete, including the absence of
      // an attachment. Do not fill their missing types from a caption cache.
      if (message.role !== "user" || Number.isSafeInteger(row?.shoggoth?.transcriptSeq) || message.nativeAttachments?.length) {
        return { message };
      }
      const textPart = message.parts.find(part => typeof part.text === "string");
      const parsed = extractAttachmentMarkers(textPart?.text ?? "");
      const text = parsed.text === OPENCLAW_MEDIA_PLACEHOLDER ? "" : parsed.text;
      if (textPart && (parsed.files.length || text !== textPart.text?.trim())) textPart.text = text;
      if (parsed.files.length && !message.files?.length) message.files = parsed.files;
      const imageCount = parsed.imageCount || message.files?.filter(file => file.kind === "image").length || 0;
      const knownFiles = message.files?.filter(file => file.kind !== "image") ?? [];
      const captionOnly = !!text && !imageCount && !knownFiles.length;
      const counts = legacyCounts.get(text) ?? { images: 0, files: 0 };
      if (imageCount || captionOnly) counts.images++;
      if (knownFiles.length || captionOnly) counts.files++;
      legacyCounts.set(text, counts);
      return { message, text, imageCount, knownFiles, captionOnly, counts };
    }).filter(({ message }) => !isInterruptMarker(message));
    const messages = rows.map(({ message }) => message);
    if (!legacyCounts.size) return messages;
    const legacy = rows.filter(row => row.counts);
    const openStore = batchAttachmentReads();
    const operations = await Promise.all(legacy.map(({ message }) => message.idempotencyKey
      ? getOperationAttachments(key, message.idempotencyKey, openStore) : undefined));
    await Promise.all(
      legacy.map(async ({ message: m, text, imageCount, knownFiles, captionOnly, counts }, index) => {
        if (text === undefined || !counts) return;
        const exact = operations[index];
        if (exact?.length) {
          m.retryAttachments = exact;
          m.images = exact.filter(item => !item.kind || item.kind === "image").map(item => item.dataUrl);
          m.files = exact.filter(item => item.kind && item.kind !== "image").map(item => ({
            name: item.name, kind: item.kind || "file", src: item.dataUrl, mimeType: item.mimeType,
            sizeBytes: item.sizeBytes, durationMs: item.durationMs, width: item.width, height: item.height,
          }));
          return;
        }
        // A legacy lookup needs a unique candidate for this media type. Empty
        // captions also need attachment facts from the same history row.
        const [cached, cachedFiles] = await Promise.all([
          counts.images === 1 && !m.images?.length && (imageCount || captionOnly)
            ? getImages(imgCacheKey(key, text), openStore) : undefined,
          counts.files === 1 && (knownFiles?.length || captionOnly)
            ? getFiles(fileCacheKey(key, text), openStore) : undefined,
        ]);
        if (cached?.length && (!imageCount || cached.length === imageCount)) {
          m.images = cached;
          m.files = knownFiles;
        }
        if (!cachedFiles?.length) return;
        if (!m.files?.length) m.files = cachedFiles;
        else {
          const byName = new Map<string, typeof cachedFiles>();
          for (const cached of cachedFiles) byName.set(cached.name, [...(byName.get(cached.name) || []), cached]);
          m.files = m.files.map((f) => {
            const cached = byName.get(f.name)?.shift();
            return cached && !f.path ? { ...f, kind: f.kind || cached.kind, src: f.src ?? cached.src } : f;
          });
        }
      }),
    );
    return messages;
  }, []);

  const historyControllerRef = useRef<ReturnType<typeof createHistoryController<ChatMsg>> | null>(null);
  const loadHistory = useCallback(async (key: string, _opts?: { refresh?: boolean }) => {
    await historyControllerRef.current?.load(key);
  }, []);

  const decorateHistoryWithLiveState = useCallback((key: string, history: ChatMsg[]): ChatMsg[] => {
    history = localSlashHistoryRef.current.merge(key, history);
    history = openclawPreamblesRef.current.merge(key, history);
    const tools = liveToolsRef.current.get(key) || [];
    const thinking = pendingThinkingRef.current.get(key) || "";
    const plan = pendingPlanRef.current.get(key) || [];
    const prompts = displayPromptsFor(key);
    const withoutProgressProjection = history.filter((message) => message.ephemeral !== "progressCard");
    if (!tools.length && !thinking.trim() && !prompts.length && !inFlightRef.current.has(key)) {
      return withoutProgressProjection.filter((message) => !message.pending);
    }
    return applyToolStream(withoutProgressProjection, tools, thinking, plan, prompts);
  }, [displayPromptsFor]);

  const historyPager = useMemo(() => createChatHistoryPager<unknown>({
    request: async (key, cursor) => {
      const response = await send("chat.history", { sessionKey: key, page: true, limit: 100, ...(cursor ? { cursor } : {}) });
      return response?.payload;
    },
    window: chatHistoryWindow,
    id: rawHistoryId,
  }), [send]);
  const clearArchiveForSource = useCallback((key: string) => {
    setHistoryBoundaryKey(null);
    archivePrefixRef.current = { key: "", msgs: [] };
    archivePagesRef.current = null;
    archiveGenerationRef.current++;
    archiveLoadingRef.current = false;
    setArchive({ key, status: "idle" });
  }, []);

  const commitCanonicalHistory = useCallback((key: string, msgs: ChatMsg[]) => {
    subagentActivity.observeHistory(key, msgs);
    observeReply(key, latestUnreadReplyTime(key, msgs));
    if (searchHistoryWindowKeyRef.current === key) {
      searchHistoryWindowKeyRef.current = null;
      setArchive({ key, status: "idle" });
    }
    const arc = archivePrefixRef.current.key === key ? archivePrefixRef.current.msgs : [];
    const history = arc.length ? [...arc, ...msgs] : msgs;
    const canonicalMessages = supportsOptimisticHistory(chatBackendDescriptorsRef.current, backendOfSession(key))
      ? optimisticHistoryRef.current.merge(key, history) : history;
    const visibleMessages = retainLiveLayout(messagesRef.current, decorateHistoryWithLiveState(key, canonicalMessages));
    messagesRef.current = visibleMessages;
    setMessages(visibleMessages);
    historyLoadedRef.current = true;
    historyVisibleRef.current = true;
    setHistoryLoaded(true);
    setHistoryVisible(true);
    setHistoryError(null);

    let realTs = 0;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (isRealActivity(msgs[i])) {
        realTs = msgs[i].ts ?? 0;
        break;
      }
    }
    if (realTs > 0) {
      advanceRealActivity(key, realTs);
    } else if (msgs.length) {
      const oldest = msgs.find((m) => typeof m.ts === "number")?.ts ?? 0;
      if (oldest > 0) setRealTimeBounds((p) => ({ ...p, [key]: Math.min(p[key] ?? Infinity, oldest) }));
    }
  }, [advanceRealActivity, decorateHistoryWithLiveState, observeReply, subagentActivity]);

  const commitOpenedHistory = useCallback((key: string, msgs: ChatMsg[], cacheVisible: boolean) => {
    const session = sessionsRef.current.find(row => row.key === key);
    if (!visibleInView(session || { key })) return;
    const prevKey = activeKeyRef.current;
    // A running session can restore a live snapshot without a canonical
    // commit. Apply its reading limit as soon as that snapshot mounts.
    const landOnUnread = !fixedKey && prevKey !== key && pendingSearchJumpKeyRef.current !== key
      && !inFlightRef.current.has(key) && !isSessionReplyPending(session);
    unreadLandingRef.current = landOnUnread
      ? { key, after: sessionReadAt(unreadStateRef.current, key), pending: true, confirmed: unreadReadyRef.current }
      : null;
    setUnreadAnchor({ key, messageId: null, pending: landOnUnread });
    if (prevKey && prevKey !== key) {
      draftsRef.current.set(prevKey, inputRef.current);
      attachmentDraftsRef.current.set(prevKey, attachmentsRef.current);
    }
    // Reopening the current session can finish after the user starts typing.
    // Its history must not restore an older draft or attachment snapshot.
    if (!fixedKey && prevKey !== key) {
      // Wait for the history switch to commit. A superseding click must never
      // copy the placeholder input into the other Agent's composer.
      if (session && !session.agentOffline && !isBackgroundSession(key, session.kind)) {
        const scope = sessionAgentScope(session);
        const source = retiredMainDrafts.current.get(scope);
        if (source && source !== key) {
          const text = draftsRef.current.get(source);
          if (text) draftsRef.current.set(key, [draftsRef.current.get(key), text].filter(Boolean).join("\n"));
          const added = attachmentDraftsRef.current.get(source);
          if (added?.length) {
            const existing = attachmentDraftsRef.current.get(key) ?? [];
            attachmentDraftsRef.current.set(key, [...existing, ...added.filter(item => !existing.some(old => old.id === item.id))]);
          }
          draftsRef.current.delete(source);
          attachmentDraftsRef.current.delete(source);
          retiredMainDrafts.current.delete(scope);
        }
      }
      const restored = draftsRef.current.get(key) ?? "";
      setInput(restored);
      inputRef.current = restored;
      setComposerAttachments(supportsBackendAttachments(
        backendOfSession(key),
        capabilitiesForSession(key),
        chatSurfacesOf(chatBackendDescriptorsRef.current, backendOfSession(key)),
      )
        ? attachmentDraftsRef.current.get(key) ?? [] : []);
    }
    setSlashOpen(false);
    setSlashMode("command");
    histPosRef.current = -1;
    setHiddenIds(readIdSet(HIDDEN_PREFIX, key));
    setPinnedIds(readIdSet(PINNED_PREFIX, key));
    setPinnedOnly(false);
    setPinNavIndex(0);
    setQuote(null);
    setMenu(null);
    // Every open replaces the transcript, including a second click on the
    // selected Agent. Its new DOM needs an initial landing even for the same key.
    settledKeyRef.current = null;
    atBottomRef.current = true;
    const sequence = replyTurns.get(key)?.sequence ?? 0;
    lastScrolledSendSeqRef.current = sequence;
    setSendSeq(sequence);
    if (sequence) replyScroll.start();
    else replyScroll.reset();
    activeKeyRef.current = key;
    stoppedScrollKeyRef.current = null;
    setActiveKey(key);
    const restoredMessages = supportsOptimisticHistory(chatBackendDescriptorsRef.current, backendOfSession(key))
      ? optimisticHistoryRef.current.merge(key, msgs) : msgs;
    const visibleMessages = decorateHistoryWithLiveState(key, restoredMessages);
    messagesRef.current = visibleMessages;
    setMessages(visibleMessages);
    historyLoadedRef.current = false;
    historyVisibleRef.current = cacheVisible;
    setHistoryLoaded(false);
    setHistoryVisible(cacheVisible);
    setHistoryError(null);
    setHistoryBoundaryKey(null);
    setArchive({ key, status: "idle" });
    historyPager.reset(key);
    const earlier = { key, cursor: null, loading: false, error: false };
    earlierHistoryRef.current = earlier; setEarlierHistory(earlier);
    archivePrefixRef.current = { key: "", msgs: [] };
    archivePagesRef.current = null;
    archiveGenerationRef.current++;
    archiveLoadingRef.current = false;
    writeLastActive(key);
    rememberChosen(key);
    setSending(inFlightRef.current.has(key));
  }, [decorateHistoryWithLiveState, historyPager, rememberChosen, replyScroll, replyTurns, visibleInView]);

  const chatHistoryController = useMemo(() => createHistoryController<ChatMsg>({
    backendOfSession,
    agentOfSession: agentOf,
    getCacheScope: async (backendId, key) => {
      const value = await getChatCacheScope(backendId, key);
      if (value.backendId !== backendId || !value.cacheScope) return undefined;
      return value.memoryOnly ? { scope: value.cacheScope, memoryOnly: true } : value.cacheScope;
    },
    getCached: async (scope, key) => {
      const cached = await getCachedChatHistory(scope, key);
      return cached?.slice(chatHistoryPageStart(cached, cached.length, key));
    },
    putCached: putCachedChatHistory,
    deleteCached: deleteCachedChatHistory,
    clearCachedExcept: clearCachedChatHistoryExcept,
    prepare: prepareHistoryMessages,
    requestCanonical: key => historyPager.refresh(key),
    latestWindow: historyPager.latestWindow,
    releaseCanonical: raw => historyPager.release(raw),
    isInFlight: (key) => inFlightRef.current.has(key),
    observeLiveHistory: (key, msgs, raw) => {
      if (historyPager.isProvisional(raw) || (historyPager.current?.sourceId
        && historyPager.sourceOf(raw) !== historyPager.current.sourceId)) return;
      const reports = inputReports(msgs);
      setLiveReports(reports.size ? { key, reports } : null);
    },
    commitOpen: commitOpenedHistory,
    commitCanonical: (key, msgs, raw) => {
      const previousSource = historyPager.current?.sourceId;
      const provisional = historyPager.isProvisional(raw);
      if (!historyPager.commit(raw)) return;
      setLiveReports(null);
      // Bind to the saved user turn only after the optimistic snapshot has
      // settled. A newer turn from another client must not inherit this one.
      const turn = replyTurns.get(key);
      if (turn && !provisional && !inFlightRef.current.has(key)) {
        const user = msgs[latestUserIndex(msgs)];
        if (user) {
          const userKey = user.nativeRunId ?? user.id ?? user.idempotencyKey ?? keyedChatMessages([user])[0].key;
          if (turn.userKey && turn.userKey !== userKey) forgetReplyTurn(key);
          else turn.userKey = userKey;
        }
      }
      if (previousSource && previousSource !== historyPager.current?.sourceId) clearArchiveForSource(key);
      commitCanonicalHistory(key, msgs);
      if (provisional) historyControllerRef.current?.markNeedsRevalidate(key);
      if (activeKeyRef.current === key && !(earlierHistoryRef.current.key === key && earlierHistoryRef.current.loading)) {
        const next = { key, cursor: historyPager.hasMore ? historyPager.current!.token : null, loading: false, error: false };
        earlierHistoryRef.current = next; setEarlierHistory(next);
      }
    },
    commitFailure: (key, error) => {
      if (activeKeyRef.current !== key || historyLoadedRef.current) return;
      setHistoryError(error instanceof Error ? error.message : String(error));
    },
  }), [clearArchiveForSource, commitCanonicalHistory, commitOpenedHistory, forgetReplyTurn, historyPager, prepareHistoryMessages, replyTurns]);
  historyControllerRef.current = chatHistoryController;

  useEffect(() => () => chatHistoryController.cancelInitialReadRetry(), [chatHistoryController]);

  // The capture host starts a normal WorkRun outside this socket. A history
  // request attaches the normal observer, including any pending requests.
  const observedPanelTurn = useRef<string>();
  useEffect(() => {
    if (!fixedKey || fixedKey !== activeKey || !connected || !historyLoaded) return;
    if (!panel?.accepted || !panel.turnId || observedPanelTurn.current === panel.turnId) return;
    observedPanelTurn.current = panel.turnId;
    // Let the live observer deliver the terminal event before reloading. A
    // second history read here at settlement would cancel that very observer.
    void loadHistory(fixedKey, { refresh: true });
  }, [fixedKey, activeKey, connected, historyLoaded, panel?.accepted, panel?.turnId, loadHistory]);
  const hasThread = companion?.hasThread;
  const hasRows = messages.length > 0 || !!companion?.voiceTurns.length;
  useEffect(() => {
    if (historyLoaded) hasThread?.(hasRows);
  }, [hasRows, historyLoaded, hasThread]);

  useLayoutEffect(() => {
    if (activeKey) chatHistoryController.updateLive(activeKey, messages);
  }, [activeKey, messages, chatHistoryController]);

  // Hidden conversations still receive their own text segments. Keep those
  // updates in the same renderer-only snapshot used when switching back.
  const updateSessionMessages = useCallback((key: string, update: (previous: ChatMsg[]) => ChatMsg[]) => {
    if (key === activeKeyRef.current) setMessages(update);
    else historyControllerRef.current?.updateLive(key, update);
  }, []);


  const { verifyPendingTrackedSends, requestNativeStop } = useChatSendRecovery({
    loadHistory,
    setVerificationKeys,
    backendOfSession,
    chatBackendDescriptorsRef,
    pendingReceiptReadsRef,
    sendObservationEpochRef,
    send,
    terminalObservedSendRef,
    acceptTrackedSend,
    runStatusBySessionRef,
    telemetrySends,
    nativeStopsRef,
    clearNativeStop,
    pendingSendDraftRef,
    optimisticHistoryRef,
    sendQueueRef,
    setQueueTick,
    restoreRejectedSend,
    activeKeyRef,
    tRef,
    setToast,
    liveTimelinesRef,
    timelineFeed,
    updateSessionMessages,
    liveToolsRef,
    pendingThinkingRef,
    progressCardsRef,
    pendingPlanRef,
    replacePendingPrompts,
    liveTextRef,
    steerTextBaselineRef,
    markInFlight,
    setSending,
    inFlightRef,
    verifyTrackedSendRef,
    stopRequestsRef,
    sessionSupportsDurableStop,
    observedNativeRunBySessionRef,
    setError,
  });

  // sessions.list is paginated (the gateway caps each page at 200; totalCount can
  // be 1000+). Page through with offset so each agent's session list is complete.
  const fetchAllSessions = useCallback(async (): Promise<SessionListSnapshot> => {
    // Dedup by key: the federating proxy merges OpenClaw + Hermes lists, so
    // paging by offset can re-emit the same session across pages (observed:
    // Hermes rows appearing twice). A Map keyed on session key keeps the latest.
    const byKey = new Map<string, SessionRow>();
    // 本轮列表缺了谁（proxy 降级时自报）。满血响应不带这个字段 → 保持空集，恢复后
    // 上一轮保留下来的旧行会被新列表正常覆盖。
    const degraded = new Set<string>();
    let offset = 0;
    // 老网关(≤2026.5.x)的 sessions.list 没有分页参数,严格 schema 校验直接拒
    // ("invalid sessions.list params: unexpected property 'offset'",R127 真机踩过)。
    // 首次被拒后退化为无参单页拉取(老网关会话量本就在其单页上限内)。
    let paged = true;
    for (let i = 0; i < 30; i += 1) {
      let res;
      try {
        res = await send("sessions.list", paged
          ? { limit: 200, offset, includeDerivedTitles: true, includeLastMessage: true }
          : {});
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (paged && /unexpected property/i.test(msg)) {
          paged = false;
          continue;
        }
        throw e;
      }
      const p = res?.payload || {};
      const rows: SessionRow[] = p.sessions || p.rows || [];
      for (const r of rows) if (r?.key) byKey.set(r.key, r);
      if (Array.isArray(p.degradedBackends))
        for (const id of p.degradedBackends) if (typeof id === "string" && id) degraded.add(id);
      if (!paged) break; // 单页兼容模式:老网关不分页
      const nextOffset = typeof p.nextOffset === "number" ? p.nextOffset : offset + rows.length;
      // stop on: no more, empty page, or an offset that fails to advance (guards
      // against a proxy that ignores offset and would otherwise loop forever).
      if (!p.hasMore || rows.length === 0 || nextOffset <= offset) break;
      offset = nextOffset;
    }
    // The gateway's updatedAt is stamped at create / sessions.patch only — channel
    // (Telegram) deliveries never advance it, so raise each row by the true
    // last-message time we learned from any prior chat.history load (recordActivity).
    const activity = readActivity();
    const all = Array.from(byKey.values()).map((s) => {
      const known = activity[s.key] ?? 0;
      return known > (s.updatedAt ?? 0) ? { ...s, updatedAt: known } : s;
    });
    all.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return { rows: all, degradedBackends: degraded };
  }, [send]);

  const fetchAgentDirectory = useCallback(async () => {
    const response = await send("agents.list", {});
    const roster = response?.payload;
    // A malformed successful reply is a failed read, never an empty roster.
    updateChatAgentRoster(new Map(), roster, []);
    const rows = roster.agents;
    // Chat agent ids are the federating gateway's routing namespace, so keep
    // this lookup unscoped. Management pages use backend-scoped ids below.
    return { roster, names: createAgentNameIndex(rows.map((row: any) => ({
      id: row?.id,
      name: row?.name,
      identity: row?.identity,
    }))) };
  }, [send]);

  const refreshSessions = useCallback(async (): Promise<void> => {
    const ticket = sessionListGuard.begin();
    if (fixedSession && readFixedSession) {
      const { result } = await readFixedSession();
      if (!sessionListGuard.isCurrent(ticket)) return;
      if (result?.key === fixedSession.key) {
        const row = { ...result, ...fixedSession };
        sessionsRef.current = [row];
        setSessions([row]);
        setListLive(true);
      }
      return;
    }
    let fetchedRows: SessionRow[] | null = null;
    // Roster reads remain independent: a slow/failing backend cannot block history.
    void fetchAgentDirectory()
      .then(({ names, roster }) => {
        if (!sessionListGuard.isCurrent(ticket)) return;
        agentNamesRef.current = names;
        // Descriptor discovery can finish while the first socket is reading
        // its roster. Use the latest catalog without restarting that socket.
        const backendIds = [...chatBackendDescriptorsRef.current.keys()];
        setAgentRoster(previous => updateChatAgentRoster(previous, roster, backendIds));
        setRosterObserved(!roster.degradedBackends?.length);
        commitSessions(fetchedRows || sessionsRef.current);
      })
      .catch(() => {});
    try {
      const next = await fetchAllSessions();
      if (!sessionListGuard.isCurrent(ticket)) return;
      fetchedRows = next.rows;
      degradedBackendsRef.current = next.degradedBackends;
      commitSessions(next.rows, true);
      setListLive(true);
    } catch (error) {
      if (sessionListGuard.isCurrent(ticket)) throw error;
    }
  }, [commitSessions, fetchAgentDirectory, fetchAllSessions, sessionListGuard, fixedSession, readFixedSession]);

  useEffect(
    () => () => {
      sessionListGuard.invalidate();
    },
    [sessionListGuard],
  );
  // Model / thinking changes go through sessions.patch (allowed for our
  // CONTROL_UI client id); refresh the list afterwards to reflect the new value.
  const patchSession = useCallback(
    async (patch: Record<string, unknown>, label: string, {
      key = activeKeyRef.current, quiet = false, reportError = () => true,
    }: { key?: string | null; quiet?: boolean; reportError?: () => boolean } = {}) => {
      if (!key) return false;
      const changesModel = "model" in patch;
      const quietSave = quiet || (changesModel && usesQuietModelPatch(chatBackendDescriptorsRef.current, backendOfSession(key)));
      if (!quietSave) setToast({ text: t("chat.switchingLabel", { label }), kind: "pending" });
      try {
        const res = await send("sessions.patch", { key, ...patch });
        // patch just the active row from the response (cheaper than re-paging 1000+ sessions)
        const resolved = res?.payload?.resolved || {};
        const entry = res?.payload?.entry || {};
        setSessions((prev) =>
          prev.map((s) =>
            s.key === key
              ? {
                  ...s,
                  ...(changesModel
                    ? { model: resolved.model ?? (patch.model as string) ?? s.model, modelProvider: resolved.modelProvider ?? s.modelProvider }
                    : {}),
                  ...("thinkingLevel" in patch
                    ? { thinkingLevel: (Object.hasOwn(entry, "thinkingLevel") ? entry.thinkingLevel : patch.thinkingLevel) ?? undefined }
                    : {}),
                  ...("fastMode" in patch ? { fastMode: entry.fastMode ?? patch.fastMode as boolean } : {}),
                  ...("permissionMode" in patch
                    ? { permissionMode: entry.permissionMode ?? (patch.permissionMode as string) ?? s.permissionMode }
                    : {}),
                }
              : s,
          ),
        );
        // thinkingOptions/thinkingDefault are computed per-model by the gateway and only
        // ship via sessions.list (the patch response's raw entry has neither), so a model
        // switch leaves the thinking-level list stale (e.g. gpt-5.5 missing "Extra high").
        // Re-fetch the active row's thinking fields for the new model.
        if (changesModel) {
          try {
            const lr = await send("sessions.list", { limit: 200 });
            const fresh = ((lr?.payload?.sessions || lr?.payload?.rows || []) as SessionRow[]).find((r) => r.key === key);
            if (fresh) {
              setSessions((prev) =>
                prev.map((s) =>
                  s.key === key
                    ? { ...s, thinkingOptions: fresh.thinkingOptions, thinkingDefault: fresh.thinkingDefault,
                      thinkingLevel: fresh.thinkingLevel, fastMode: fresh.fastMode }
                    : s,
                ),
              );
            }
          } catch {
            /* leave stale until the next full refresh */
          }
        }
        if (quietSave) return true;
        // R279 缺口补齐（D3.5）：如实转述后端实际落点——scope "persist" 表示当时
        // 没有活会话、写进了全局配置；warning 是网关给的补充说明（如昂贵模型提示）。
        const scope = res?.payload?.scope;
        const warning = typeof res?.payload?.warning === "string" && res.payload.warning ? res.payload.warning : "";
        const switchedText = inFlightRef.current.has(key) && scope !== "persist" ? t("chat.settingsNextTurn")
          : scope === "persist" ? t("chat.switchedPersisted", { label }) : t("chat.switchedLabel", { label });
        setToast({ text: warning ? `${switchedText}（${warning}）` : switchedText, kind: "success" });
        setTimeout(() => setToast(null), warning ? 3200 : 1600);
        return true;
      } catch (e) {
        // 切换失败的文案可能很长（后端会把网关的真实原因带进来，如「provider 已不在
        // config 里」+ 怎么修），2.6s 读不完 → 按长度给到 7s。
        const msg = e instanceof Error ? e.message : String(e);
        if (reportError()) {
          const notice = { text: t("chat.switchFailed", { msg }), kind: "error" as const };
          setToast(notice);
          setTimeout(() => setToast(current => current === notice ? null : current), msg.length > 40 ? 7000 : 2600);
        }
        return false;
      }
    },
    [backendOfSession, send, t],
  );

  const renderLiveStateForSession = useCallback((sessionKey: string) => {
    const active = activeKeyRef.current;
    if (!active || !subagentActivity.relatedKeys(active).includes(sessionKey)) return;
    setMessages((previous) => decorateHistoryWithLiveState(active, previous));
  }, [decorateHistoryWithLiveState, subagentActivity]);

  const execApprovals = useMemo(() => createExecApprovalController({
    request: send,
    changed: (sessionKey, entries) => {
      const other = (pendingPromptsRef.current.get(sessionKey) ?? []).filter(entry => !isOpenClawExecApproval(entry));
      replacePendingPrompts(sessionKey, [...other, ...entries]);
      renderLiveStateForSession(sessionKey);
    },
  }), [send, replacePendingPrompts, renderLiveStateForSession]);
  useEffect(() => () => execApprovals.dispose(), [execApprovals]);

  const recoverOpenClawQuestions = useCallback(async (sessionKey: string) => {
    const contract = gatewayContractRef.current;
    if (!gatewaySupportsQuestions(contract)) return;
    const eventEpoch = questionEventEpochRef.current;
    try {
      const response = await send("question.list", {});
      if (gatewayContractRef.current !== contract || questionEventEpochRef.current !== eventEpoch) return;
      const rawQuestions = response?.payload?.questions;
      if (!Array.isArray(rawQuestions)) return;
      const normalized = rawQuestions.map((record: unknown) => normalizeOpenClawQuestionPrompt(record));
      for (const owner of subagentActivity.relatedKeys(sessionKey)) {
        const recovered = normalized.filter((record: OpenClawQuestionPromptEntry | null): record is OpenClawQuestionPromptEntry => record?.sessionKey === owner);
        const legacy = (pendingPromptsRef.current.get(owner) ?? []).filter(entry => !isOpenClawQuestionPrompt(entry));
        replacePendingPrompts(owner, [...legacy, ...recovered]);
      }
      renderLiveStateForSession(sessionKey);
    } catch {
      // Reconnect recovery is best effort. The live requested event remains the
      // primary path and a later gateway.ready/session switch retries the list.
    }
  }, [renderLiveStateForSession, replacePendingPrompts, send, subagentActivity]);

  const clearOpenClawProgressCard = useCallback((sessionKey: string) => {
    progressCardsRef.current.delete(sessionKey);
    restoreDismissedPlan(sessionKey, "progress");
    const plan = pendingPlanRef.current.get(sessionKey);
    if (plan?.some((entry) => entry.progressRevision !== undefined)) {
      // Keep an explicit empty override until the next snapshot/turn so the dock
      // cannot recover the cleared card from a just-finalized live message.
      pendingPlanRef.current.set(sessionKey, []);
    }
    renderLiveStateForSession(sessionKey);
  }, [renderLiveStateForSession, restoreDismissedPlan]);

  const refreshOpenClawProgressCard = useCallback(async (
    sessionKey: string,
    expectedRevision?: number,
    eventEpoch = progressEventEpochRef.current.get(sessionKey) ?? 0,
  ) => {
    const contract = gatewayContractRef.current;
    if (!gatewaySupportsProgressCards(contract)) return;
    try {
      const response = await send("progressCard.get", { sessionKey });
      if (gatewayContractRef.current !== contract) return;
      if ((progressEventEpochRef.current.get(sessionKey) ?? 0) !== eventEpoch) return;
      if (response?.payload?.card === null) {
        clearOpenClawProgressCard(sessionKey);
        return;
      }
      const card = normalizeOpenClawProgressCard(response.payload.card, sessionKey);
      if (!card || (expectedRevision !== undefined && card.revision < expectedRevision)) return;
      const previous = progressCardsRef.current.get(sessionKey);
      if (previous && previous.revision > card.revision) return;
      progressCardsRef.current.set(sessionKey, card);
      pendingPlanRef.current.set(sessionKey, progressCardPlan(card));
      renderLiveStateForSession(sessionKey);
    } catch {
      // Durable progress stays at the last acknowledged revision until a later
      // changed event/reconnect can refresh it; never replace it with partial data.
    }
  }, [clearOpenClawProgressCard, renderLiveStateForSession, send]);

  // Answer a blocking agent prompt card (approval/clarify/sudo/secret). Keep
  // the card until the backend acknowledges the exact request: optimistic
  // removal made a transient relay failure impossible to retry.
  const respondPrompt = useCallback(
    async (entry: ChatPromptEntry, data: ChatPromptResponse) => {
      const activeSessionKey = activeKeyRef.current;
      const openClawQuestion = isOpenClawQuestionPrompt(entry) ? entry : null;
      const execApproval = isOpenClawExecApproval(entry) ? entry : null;
      const sk = execApproval?.sessionKey || openClawQuestion?.sessionKey || activeSessionKey;
      if (!sk) return;
      const promptBackend = backendOfSession(sk);
      const anchors = entry.requestId && sk === activeSessionKey
        ? promptHistoryAnchor(messagesRef.current, entry.requestId) : [];
      const responding = "version" in entry && entry.kind === "user_input"
        ? { key: sk, pair: JSON.stringify([entry.runId, entry.requestId]) } : null;
      if (responding) setAnsweringInput(responding);
      try {
        let receipt: any;
        if (execApproval) {
          await execApprovals.respond(execApproval, data.choice);
          acknowledgeDashboardPrompt({ backendId: promptBackend, requestId: execApproval.requestId });
          return;
        }
        if (openClawQuestion) {
          if (!gatewaySupportsQuestions(gatewayContractRef.current)) {
            throw new Error(t("chat.notConnected"));
          }
          await send("question.resolve", openClawQuestionResolveParams(openClawQuestion.id, data));
        } else {
          receipt = await send("chat.respond", "version" in entry
            ? { sessionKey: sk, requestId: entry.requestId, ...data }
            : { sessionKey: sk, kind: entry.kind, requestId: entry.requestId, ...data });
          if ("version" in entry && receipt?.payload?.state === "responded"
            && receipt.payload.run?.id === entry.runId && receipt.payload.requestId === entry.requestId) {
            acknowledgeDashboardPrompt({ backendId: promptBackend, runId: entry.runId, requestId: entry.requestId });
          }
        }
        const arr = (pendingPromptsRef.current.get(sk) ?? []).filter((e) => e.id !== entry.id);
        replacePendingPrompts(sk, arr);
        if (!openClawQuestion) {
          // R339:时间线里的等待确认步落定为「已确认:<choice>」(密钥类不带值,只记应答)。
          timelineFeed(sk, { kind: "promptAnswer", requestId: entry.requestId, choice: data.choice });
        }
        if (entry.requestId && "version" in entry && entry.kind === "user_input"
          && inFlightRef.current.has(sk) && Array.isArray(receipt?.payload?.messages)
          && receipt.payload.messages.every((message: any) => message?.shoggoth?.runId === entry.runId)) {
          const messages = receipt.payload.messages.map(normalize);
          const requestId = entry.requestId;
          // Text written before the request stays above the answer; the rest of
          // the run continues in a new bubble, like an accepted steer.
          if (anchors.some(message => promptMessageHasText(message, requestId)))
            steerTextBaselineRef.current.set(sk, liveTextRef.current.get(sk) || "");
          updateSessionMessages(sk, previous => applyPromptHistory(previous, requestId, messages, anchors, {
            freeze: (message) => ({ ...message, pending: false, keepLiveLayout: true,
              nativeRunId: message.nativeRunId ?? entry.runId,
              parts: message.parts.filter(part => !["thinking", "toolCall", "toolResult", "plan"].includes(part.type)) }),
            continuation: () => ({ role: "assistant", nativeRunId: entry.runId, pending: true,
              parts: composePendingParts(liveToolsRef.current.get(sk) || [], "", pendingThinkingRef.current.get(sk) || "",
                pendingPlanRef.current.get(sk) || [], displayPromptsFor(sk)) }),
          }));
        }
        renderLiveStateForSession(sk);
      } catch (e) {
        const secretQuestion = openClawQuestion?.questions.some((question) => question.isSecret) === true;
        const message = secretQuestion ? t("chat.requestFailed") : e instanceof Error ? e.message : String(e);
        setToast({ text: t("chat.promptRespondFailed", { msg: message }), kind: "error" });
        setTimeout(() => setToast(null), 2600);
        throw secretQuestion ? new Error(t("chat.requestFailed")) : e;
      } finally {
        if (responding) setAnsweringInput(current => current === responding ? null : current);
      }
    },
    [backendOfSession, displayPromptsFor, execApprovals, renderLiveStateForSession, replacePendingPrompts, send, updateSessionMessages],
  );

  // Switch the model — one path for every backend: `sessions.patch {model}`.
  // OpenClaw sessions go upstream to the gateway; foreign (e.g. Hermes) ones are
  // routed by the proxy to the owning backend's setSessionModel(). Hermes used to
  // be special-cased here into a `/model …` chat message, which needed a live
  // session and so could never repair an agent whose model config was broken —
  // and reported success as soon as the message was *delivered*, regardless of
  // whether the switch landed. patchSession() awaits the real result.
  const changeModel = useCallback(
    async (modelId: string | null, pickedProvider?: string) => {
      const key = activeKeyRef.current;
      if (!key) return;
      // 用户主动选的模型立即反映到选择器（在下一条回答回来前不被实际模型覆盖）。
      setPickedModel(modelId);
      // 同一个 id 可能横跨多个 provider（如 deepseek-v4-flash 同时在 deepseek/xiaomi/
      // volcengine）。优先使用 Agent 能力声明的 scope/provider，再使用菜单里
      // 用户实际点中的 provider；只有候选唯一时才自动继承。
      const modelCaps = capabilitiesForSession(key);
      const scopedProvider = modelCaps?.modelProvider;
      const requestedProvider = pickedProvider
        && (!scopedProvider || pickedProvider === scopedProvider)
        ? pickedProvider
        : scopedProvider;
      const scopedModels = models.filter((model) =>
        (!modelCaps?.modelScope || model.modelScopes?.includes(modelCaps.modelScope))
        && (!scopedProvider || model.provider === scopedProvider),
      );
      const selectedModel = inheritedModelChoice(
        scopedModels,
        modelId,
        backendOfSession(key),
        requestedProvider,
      );
      const provider = requestedProvider ?? selectedModel?.provider;
      // UI keeps the raw model id and its identity metadata separate. The proxy
      // adapts that neutral shape at each backend protocol boundary.
      const patch = {
        model: modelId,
        ...(provider ? { modelProvider: provider } : {}),
        ...(selectedModel?.acpProviderRef ? { acpProviderRef: selectedModel.acpProviderRef } : {}),
      };
      const switched = await measureTelemetry("model_switch", backendOfSession(key),
        () => patchSession(patch, t("chat.labelModel")), result => result ? "success" : "error");
      if (!switched && activeKeyRef.current === key) setPickedModel(null);
    },
    [patchSession, models],
  );

  // Use persisted session settings when available, with a transient fallback
  // for backends that do not echo fastMode. Only reflect successful changes.
  const [fastByKey, setFastByKey] = useState<Record<string, boolean>>({});

  useChatGatewayEvents({
    liveToolsRef,
    pendingThinkingRef,
    pendingPlanRef,
    liveTextRef,
    steerTextBaselineRef,
    liveTimelinesRef,
    wsRef,
    hadConnectedRef,
    fixedKey,
    setConnected,
    subagentActivity,
    setEverConnected,
    setError,
    refreshGroupChats,
    inFlightRef,
    nativeStopsRef,
    interactiveRunsRef,
    runStatusBySessionRef,
    steerBySessionRef,
    observedRunBySessionRef,
    observedNativeRunBySessionRef,
    setRunningKeys,
    setSending,
    activeKeyRef,
    send,
    chatHistoryController,
    refreshSessions,
    verifyPendingTrackedSends,
    requestNativeStop,
    pending,
    tRef,
    gatewayContractRef,
    execApprovals,
    setGatewayContract,
    setWatchPrompts,
    sessionsRefreshTimerRef,
    questionEventEpochRef,
    pendingPromptsRef,
    replacePendingPrompts,
    renderLiveStateForSession,
    progressEventEpochRef,
    refreshOpenClawProgressCard,
    sessionBoardProbeEpochRef,
    setSessionBoardLoading,
    sessionBoardStaleRef,
    setSessionBoardStale,
    sessionBoardRefreshTimerRef,
    setSessionBoardReload,
    setBackgroundApprovalRevision,
    setBackgroundRevision,
    loadHistory,
    activeGroupIdRef,
    historyErrorRef,
    historyPager,
    setCapsEpoch,
    setRuntimeModelsEpoch,
    refreshStatusRef,
    chatBackendDescriptorsRef,
    backendOfSession,
    acceptTrackedSend,
    sessionSupportsDurableStop,
    chatBackendDescriptors,
    telemetrySends,
    openclawPreamblesRef,
    timelineFeed,
    setVerificationKeys,
    terminalObservedSendRef,
    sendObservationEpochRef,
    clearNativeStop,
    restoreRejectedSend,
    setRunWaitBySession,
    markInFlight,
    progressCardsRef,
    setMessages,
    slashWatchdogRef,
    updateSessionMessages,
    displayPromptsFor,
    restoreDismissedPlan,
    reloadOnFinalRef,
    bumpSession,
    rememberChosen,
    advanceRealActivity,
    setPreviewTimes,
    setPreviews,
    setSessions,
    decorateHistoryWithLiveState,
    historyRefreshKeyRef,
    historyRefreshTimerRef,
    activeKey,
    gatewayContract,
    recoverOpenClawQuestions,
  });

  // Keep the latest draft text in a ref so openSession can stash it per session
  // without making the (stable) callback depend on `input`.
  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  const updateJumpVisibility = useCallback(() => {
    const thread = threadRef.current;
    // Portal approvals arrive independently of the message list. Their actions
    // must remain reachable even when the last reply is already on screen.
    const approvals = thread?.querySelectorAll("[data-mcp-approval] .chat-prompt__actions");
    const parts = approvals?.length ? [approvals[approvals.length - 1]] : latestMessagePartsRef.current;
    if (!thread?.clientHeight || !parts.length) {
      setShowJump(false);
      return;
    }
    const viewport = thread.getBoundingClientRect();
    const style = getComputedStyle(thread);
    // The thread extends behind the floating docks. Fully masked/covered
    // content does not count, but even one visible pixel of a long reply does.
    const top = chatContentTop(thread);
    const bottom = viewport.bottom - (parseFloat(style.getPropertyValue("--chat-fade-bottom")) || 0);
    const visible = parts.some((part) => {
      const rect = part.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0
        && (approvals?.length ? rect.top >= top && rect.bottom <= bottom : rect.bottom > top && rect.top < bottom)
        && rect.right > viewport.left && rect.left < viewport.right;
    });
    // An older search window does not contain the actual latest message.
    const replyContinuesBelow = replyScroll.limited && thread.scrollHeight - thread.scrollTop - thread.clientHeight >= 80;
    setShowJump(!visible || replyContinuesBelow || searchHistoryWindowKeyRef.current === activeKeyRef.current);
  }, [replyScroll]);
  const initialScrollFrameRef = useRef<number | null>(null);
  const cancelInitialScroll = useCallback(() => {
    unreadScrollCleanupRef.current?.(); unreadScrollCleanupRef.current = null;
    if (initialScrollFrameRef.current != null) cancelAnimationFrame(initialScrollFrameRef.current);
    initialScrollFrameRef.current = null;
  }, []);
  useEffect(() => cancelInitialScroll, [cancelInitialScroll]);

  const scrollThreadToBottom = useCallback(() => {
    cancelInitialScroll();
    const el = threadRef.current;
    const key = activeKeyRef.current;
    if (!el?.clientHeight) return;
    // A smooth scroll fixes its destination before skipped history bubbles
    // have their real heights. Jump directly, then settle the newly laid-out
    // tail without traversing (and expanding) all the intervening history.
    replyScroll.follow(el);
    atBottomRef.current = true;
    let height = el.scrollHeight;
    let viewport = el.clientHeight;
    let attempts = 0;
    let stableFrames = 0;
    const settle = () => {
      initialScrollFrameRef.current = null;
      if (activeKeyRef.current !== key || !el.isConnected || !el.clientHeight) return;
      const moved = replyScroll.follow(el);
      stableFrames = !moved && el.scrollHeight === height && el.clientHeight === viewport
        ? stableFrames + 1 : 0;
      height = el.scrollHeight;
      viewport = el.clientHeight;
      atBottomRef.current = true;
      if (++attempts < 8 && stableFrames < 2) initialScrollFrameRef.current = requestAnimationFrame(settle);
      else updateJumpVisibility();
    };
    initialScrollFrameRef.current = requestAnimationFrame(settle);
  }, [cancelInitialScroll, replyScroll, updateJumpVisibility]);

  const followNewContent = useCallback(() => {
    const thread = threadRef.current;
    if (thread?.clientHeight && atBottomRef.current && stoppedScrollKeyRef.current !== activeKeyRef.current
      && initialScrollFrameRef.current == null) {
      replyScroll.follow(thread);
    }
  }, [replyScroll]);

  // The native panel can be resized without changing a message. Follow the
  // newest turn through resizes and asynchronous card mounts, unless reading up.
  useLayoutEffect(() => {
    const viewport = threadRef.current;
    const tail = fixedKey && viewport?.querySelector("[data-companion-turn]");
    if (!viewport || !tail) return;
    const observer = new ResizeObserver(followNewContent);
    observer.observe(viewport);
    observer.observe(tail);
    return () => observer.disconnect();
  }, [fixedKey, followNewContent]);

  useLayoutEffect(() => {
    if (panel?.turnId || panel?.caption?.id) scrollThreadToBottom();
  }, [panel?.turnId, panel?.caption?.id, scrollThreadToBottom]);

  const capturePrependAnchor = useCallback(() => {
    const thread = threadRef.current;
    const readAnchor = () => {
      const bounds = thread?.getBoundingClientRect();
      const node = thread && bounds ? Array.from(thread.querySelectorAll<HTMLElement>(".chat-bubble")).find(bubble => {
        const rect = bubble.getBoundingClientRect();
        return rect.bottom > bounds.top && rect.top < bounds.bottom;
      }) : undefined;
      const messageNode = node?.closest<HTMLElement>("[data-message-key]");
      return {
        height: thread?.scrollHeight ?? 0, node, top: node?.getBoundingClientRect().top,
        messageKey: messageNode?.dataset.messageKey,
        bubbleIndex: node && messageNode ? Array.from(messageNode.querySelectorAll(".chat-bubble")).indexOf(node) : undefined,
      };
    };
    const before = readAnchor();
    const scrollTop = thread?.scrollTop;
    return () => {
      // The loader temporarily adds height above the bubbles. Keep the original
      // position unless the viewport moved while the older page was in flight.
      if (thread !== threadRef.current) return;
      prependAnchorRef.current = before.node?.isConnected && thread?.scrollTop === scrollTop ? before : readAnchor();
    };
  }, []);

  const {
    loadEarlierHistory,
    openSession,
    maybeLoadArchive,
    openingSessionRef,
    sessionOpenIntentRef,
    routerNavigate,
    onThreadScroll,
    onThreadHistoryInput,
    jumpToLatest,
    sendCanvasWidgetPrompt,
  } = useChatHistoryOps({
    threadRef,
    prependAnchorRef,
    earlierHistoryRef,
    activeKeyRef,
    unreadLandingRef,
    capturePrependAnchor,
    setHistoryBoundaryKey,
    setEarlierHistory,
    historyPager,
    prepareHistoryMessages,
    historyControllerRef,
    cancelInitialScroll,
    atBottomRef,
    replyScroll,
    clearArchiveForSource,
    commitCanonicalHistory,
    archivePrefixRef,
    messagesRef,
    setMessages,
    searchJumpInActiveSession,
    historyLoaded,
    activeKey,
    unreadLoading,
    settledKeyRef,
    historyVisible,
    messages,
    scrollThreadToBottom,
    unreadState,
    hiddenIds,
    unreadReady,
    earlierHistory,
    setUnreadAnchor,
    unreadScrollCleanupRef,
    initialScrollFrameRef,
    lastScrolledSendSeqRef,
    sendSeq,
    followNewContent,
    runWaitBySession,
    historyLoadedRef,
    chatBackendDescriptorsRef,
    backendOfSession,
    archiveLoadingRef,
    archive,
    archiveGenerationRef,
    immersive,
    updateJumpVisibility,
    stoppedScrollKeyRef,
    searchHistoryWindowKeyRef,
    setShowJump,
    setArchive,
    loadHistory,
    connectedOnceBackendsRef,
    setBackendStatuses,
    setStartingBackends,
    setRecoveryBackends,
    setReadyAgentIds,
    refreshStatusRef,
    chatBackendScopeKey,
    chatHistoryController,
    readyAgentIds,
    connectedBackends,
    recoveryBackends,
    observedRecoveryBackendsRef,
    verifyTrackedSendRef,
    sendControllerRef,
    sendChatMessageRef,
    chatBackendDescriptors,
    activeModelsBackend,
    usesRuntimeModelPicker,
    setModelsError,
    agentModelCatalog,
    refreshActiveModelsRef,
    modelsBackendRef,
    setModels,
    setModelsLoading,
    activeModelsAgentId,
    connected,
    sessionsRef,
    setOpenGroup,
    pendingSearchJumpKeyRef,
    searchJumpTokenRef,
    searchJumpRequestTokenRef,
    setPendingSearchJump,
    inFlightRef,
    routerLocation,
    activeGroupIdRef,
    groupChatEnabled,
    appToast,
    t,
    setImmersive,
    refreshGroupChats,
    setAvatarVersion,
    wsRef,
    setQuote,
    composerRef,
    setError,
    fetchAllSessions,
    backendOfKnownAgent,
    archivePagesRef,
    ensureSessionRow,
    refreshSessions,
    visibleInView,
    setInput,
    setSessionBoardViewMode,
    setPinnedOnly,
  });

  useLayoutEffect(() => {
    if (!pinnedReport) return;
    report.setExpanded(false);
    return () => {
      setNewSideChat(null);
      setOpenBackgroundTask(null);
      setCreatedReportChat(undefined);
      setCheckedReport(null);
    };
  }, [pinnedReport, report.setExpanded]);
  // The page lookup can discover a session that was published after this
  // window loaded. Refresh its real row before offering to start a new chat.
  useEffect(() => {
    if (!needsReportRefresh || !connected || !listLive || !pinnedReport) return;
    let disposed = false;
    void refreshSessions().then(() => {
      if (!disposed) setCheckedReport(pinnedReport);
    }).catch(() => {});
    return () => { disposed = true; };
  }, [needsReportRefresh, connected, listLive, pinnedReport, refreshSessions]);
  useEffect(() => {
    if (!pinnedKey) return;
    setOpenGroup(null);
    if (activeKeyRef.current !== pinnedKey || openingSessionRef.current) void openSession(pinnedKey).catch(() => {});
  }, [pinnedKey, openSession]);

  // Retried list reads clear cached offline markers after a missed readiness
  // broadcast. Do not refetch in response to each identical list response.
  const waitingForAgentList = !!connected && !!backendStatuses?.some(status =>
    status.connected && !disabledBackends.has(status.id) && status.info?.readyAgentIds?.some(id =>
      unavailableAgents.has(JSON.stringify([status.id, id])) && isChatAgentListed(agentRoster, status.id, id)));
  useEffect(() => {
    if (!waitingForAgentList) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const retry = async () => {
      await Promise.all([refreshStatusRef.current?.(), refreshSessions().catch(() => {})]);
      if (!stopped) timer = setTimeout(retry, 15_000);
    };
    timer = setTimeout(retry, 3000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [waitingForAgentList, refreshSessions]);

  // Inject a local (client-generated) info/result message — used to render slash
  // command output that OpenClaw handles client-side (its gateway sends no echo).
  const pushLocal = (text: string) =>
    setMessages((prev) => [
      ...prev,
      { role: "system", local: true, parts: [{ type: "text", text }], ts: Date.now() },
    ]);

  const helpText = (commands: SlashCommand[]) =>
    `**${t("chat.availableCommands")}**\n` +
    commands.map((c) => `- \`/${c.name}${c.args ? " " + c.args : ""}\` — ${translateSlashDescription(c.description, t)}`).join("\n");

  const formatPayloadSize = (bytes: number) => bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  const maxPayloadForSession = (key: string) => {
    const caps = capabilitiesForSession(key);
    return (caps?.gatewayPolicy ? gatewayContractRef.current?.policy.maxPayload : undefined)
      ?? caps?.maxPayloadBytes;
  };
  const inspectChatSendPayload = (key: string, text: string, atts: readonly ChatAttachment[],
    expectedModel = composerChoice.expectedModel) => {
    const maxPromptBytes = capabilitiesForSession(key)?.maxPromptBytes;
    const promptBytes = new TextEncoder().encode(JSON.stringify(text)).byteLength;
    if (maxPromptBytes && promptBytes > maxPromptBytes) {
      return { allowed: false, payloadBytes: promptBytes, maxPayload: maxPromptBytes };
    }
    return gatewayRequestPayloadBudget(
      String(reqId.current),
      "chat.send",
      buildChatSendParams(key, text, CHAT_SEND_IDEMPOTENCY_SAMPLE, atts, expectedModel),
      maxPayloadForSession(key),
    );
  };
  const chatSteerParams = (key: string, message: string) => {
    const run = steerBySessionRef.current.get(key);
    return { sessionKey: key, message, ...(run && run.runId === observedNativeRunBySessionRef.current.get(key)
      ? { expectedRunId: run.runId } : {}) };
  };
  const inspectChatSteerPayload = (key: string, text: string) => {
    const maxPromptBytes = capabilitiesForSession(key)?.maxPromptBytes;
    const promptBytes = new TextEncoder().encode(JSON.stringify(text)).byteLength;
    if (maxPromptBytes && promptBytes > maxPromptBytes) {
      return { allowed: false, payloadBytes: promptBytes, maxPayload: maxPromptBytes };
    }
    return gatewayRequestPayloadBudget(
      String(reqId.current),
      "chat.steer",
      chatSteerParams(key, text),
      maxPayloadForSession(key),
    );
  };
  const showPayloadLimit = (translationKey: string, payloadBytes: number, maxPayload?: number) => {
    setToast({
      text: t(translationKey, {
        size: formatPayloadSize(payloadBytes),
        limit: formatPayloadSize(maxPayload ?? 0),
      }),
      kind: "error",
    });
    setTimeout(() => setToast(null), 4200);
  };

  const canStartChatSend = (key: string) => sendControllerRef.current.canSend(key)
    && !preparingSecretInputRef.current.has(key)
    && !inFlightRef.current.has(key)
    && !hasPendingTrackedSend(key);

  const {
    composerChange,
    sendChatMessage,
    createChatSession,
    quotedAttachmentsForSession,
    submit,
    updateSlashMenu,
    applySlashCommand,
    applySlashArg,
    composerKeyDown,
    abortActive,
    refreshChatOrThrow,
    refreshChat,
    focusComposer,
    canDispatchComposerMessage,
    visibleComposerEl,
    compactGatewaySession,
    activeQueue,
    reclaimQueued,
    canSteerQueued,
    steerQueued,
    removeQueued,
    queueSendable,
    clearQueue,
  } = useChatSendAndSlash({
    activeKeyRef,
    canStartChatSend,
    sendQueueRef,
    telemetrySends,
    setQueueTick,
    backendOfSession,
    composerChoice,
    requireComposerModel,
    restoreSendDraft,
    inspectChatSendPayload,
    showPayloadLimit,
    recentSendRef,
    reqId,
    maxPayloadForSession,
    setError,
    t,
    interactiveRunsRef,
    markInFlight,
    setVerificationKeys,
    verifyPendingTrackedSends,
    send,
    preparingSecretInputRef,
    chatBackendDescriptorsRef,
    sendControllerRef,
    wsRef,
    inFlightRef,
    draftsRef,
    flushQueueRef,
    inFlightModelRef,
    messagesRef,
    liveTimelinesRef,
    runStatusBySessionRef,
    setRunWaitBySession,
    liveToolsRef,
    pendingThinkingRef,
    liveTextRef,
    steerTextBaselineRef,
    progressCardsRef,
    pendingPlanRef,
    observedRunBySessionRef,
    observedNativeRunBySessionRef,
    timelineFeed,
    setSending,
    advanceRealActivity,
    stoppedScrollKeyRef,
    beginReplyTurn,
    forgetReplyTurn,
    stopNoticeDeadlines,
    restoredRecoveryRef,
    optimisticHistoryRef,
    chatBackendDescriptors,
    chatHistoryController,
    setMessages,
    slashWatchdogRef,
    setToast,
    pendingSendDraftRef,
    error,
    nativeStopsRef,
    clearNativeStop,
    restoreRejectedSend,
    usesRuntimeModelPicker,
    runtimeModels,
    sendChatMessageRef,
    inspectChatSteerPayload,
    chatSteerParams,
    loadHistory,
    setRunningKeys,
    setInput,
    connected,
    connectedBackends,
    sessionsRef,
    setComposerAttachments,
    sendController,
    verificationKeys,
    canSteerSession,
    activeKey,
    queueTick,
    readyAgentIds,
    gatewayCompactions,
    updateSessionMessages,
    historyControllerRef,
    refreshSessions,
    sessionOpenIntentRef,
    models,
    modelsBackendRef,
    ensureSessionRow,
    activeGroupIdRef,
    openSession,
    pushLocal,
    getDeferredActions: () => ({
      activePermissionMode,
      permissionOptions,
      changePermissionMode,
      renameSessionTo,
      active,
      slashPool,
    }),
    messages,
    changeModel,
    patchSession,
    setFastByKey,
    fastByKey,
    openclawPreamblesRef,
    localSlashHistoryRef,
    helpText,
    reloadOnFinalRef,
    replacePendingPrompts,
    archivePrefixRef,
    setArchive,
    inputRef,
    quote,
    attachments,
    capabilitiesForSession,
    input,
    draftExcerpts,
    awaitingPickRef,
    attachmentsRef,
    excerpts,
    histRef,
    histPosRef,
    setSlashOpen,
    setQuote,
    immersiveRef,
    immersiveInputRef,
    composerRef,
    setSlashMode,
    setSlashItems,
    setSlashIndex,
    setSlashArgCmd,
    setSlashArgItems,
    slashArgCmd,
    histDraftRef,
    slashOpen,
    slashMode,
    slashArgItems,
    slashItems,
    slashIndex,
    serviceRecoveryBusyRef,
    recoveryBackends,
    sessionSupportsDurableStop,
    setPendingNativeStops,
    threadRef,
    requestNativeStop,
    refreshGroupChats,
    refreshActiveModelsRef,
  });
  useRegisterPageRefresh("/chat", refreshChatOrThrow);

  // Rename the active session to a given label (sessions.patch)。沉浸模式的自绘重命名
  // 输入框直接调这里——Electron 渲染进程不支持 window.prompt。
  const renameSessionTo = async (next: string, key = activeKeyRef.current): Promise<boolean> => {
    if (!key) return false;
    const label = next.trim();
    try {
      await send("sessions.patch", { key, label: label || null });
      setSessions((prev) => prev.map((s) => (s.key === key ? { ...s, label: label || undefined } : s)));
      setToast({ text: t("chat.renamed"), kind: "success" });
      setTimeout(() => setToast(null), 1600);
      return true;
    } catch (e) {
      setToast({ text: t("chat.renameFailed", { msg: e instanceof Error ? e.message : String(e) }), kind: "error" });
      setTimeout(() => setToast(null), 2600);
      return false;
    }
  };

  // Delete / archive the active session (sessions.delete), then fall back to auto-select.
  const deleteActiveSession = async () => {
    const key = activeKeyRef.current;
    if (!key) return;
    if (!window.confirm(t("chat.deleteSessionConfirm"))) return;
    try {
      await send("sessions.delete", { key });
    } catch (e) {
      setToast({ text: t("chat.deleteFailed", { msg: e instanceof Error ? e.message : String(e) }), kind: "error" });
      setTimeout(() => setToast(null), 2600);
      return;
    }
    await chatHistoryController.delete(key);
    forgetReplyTurn(key);
    optimisticHistoryRef.current.forget(key);
    openclawPreamblesRef.current.forget(key);
    localSlashHistoryRef.current.forget(key);
    markInFlight(key, false);
    draftsRef.current.delete(key);
    syntheticRowsRef.current.delete(key); // 删了就别再被 mergeSynthetic 复活
    replacePendingPrompts(key, []);
    if (pendingPlanRef.current.get(key)?.some((entry) => entry.progressRevision !== undefined)) {
      pendingPlanRef.current.delete(key);
    }
    progressCardsRef.current.delete(key);
    progressEventEpochRef.current.delete(key);
    setSessions((prev) => prev.filter((s) => s.key !== key));
    // Stay with the SAME agent: land on its next most-recent session instead of
    // bouncing to whichever other agent was last active (the old auto-land).
    const sibling = activeAgentSessions.find((s) => s.key !== key);
    if (sibling) {
      openSession(sibling.key);
    } else {
      setActiveKey(null);
      activeKeyRef.current = null;
      setMessages([]);
    }
    setToast({ text: t("chat.sessionDeleted"), kind: "success" });
    setTimeout(() => setToast(null), 1600);
  };

  const copyText = (md: string, media: MessageAttachment[] = []) => {
    const key = activeKeyRef.current;
    copyChatMessage(md, media, () => activeKeyRef.current === key, t, setToast);
  };

  // Un-hide specific message ids of a GIVEN session (the undo toast). Keyed
  // explicitly — the toast outlives session switches, so resolving the key at
  // click time would silently write the wrong session's hidden set.
  const unhideIds = (key: string, ids: string[]) => {
    if (!key || !ids.length) return;
    const n = readIdSet(HIDDEN_PREFIX, key);
    ids.forEach((id) => n.delete(id));
    writeIdSet(HIDDEN_PREFIX, key, n);
    if (activeKeyRef.current === key) setHiddenIds(new Set(n));
  };
  // Hide (locally delete) a group's messages — persisted per session (server
  // untouched). Reversible only through the undo toast right away.
  const deleteGroup = (g: Group) => {
    const key = activeKeyRef.current;
    if (!key) return;
    const ids = g.msgs.map((m) => m.actionId).filter((x): x is string => Boolean(x));
    if (!ids.length) return;
    setHiddenIds((prev) => {
      const n = new Set(prev);
      ids.forEach((id) => n.add(id));
      writeIdSet(HIDDEN_PREFIX, key, n);
      return n;
    });
    // Undo targets THIS session even if the user switches away meanwhile; the
    // auto-dismiss compares identity so a later hide's toast isn't cleared by
    // an earlier hide's timer.
    const undoToast = {
      text: t("chat.hiddenN", { count: ids.length }),
      kind: "success" as const,
      action: { label: t("chat.undo"), run: () => unhideIds(key, ids) },
    };
    setToast(undoToast);
    setTimeout(() => setToast((cur) => (cur === undoToast ? null : cur)), 6000);
  };


  // attachments: read picked files to base64 data URLs (FileReader). Kinds are
  // capability-driven (getChatCapabilities): image is the universal baseline;
  // pdf / arbitrary file only where the backend's transport can deliver them.
  // Oversized files are refused up-front with backend-declared limits.
  const activeBackend = activeKey ? backendOfSession(activeKey) : "openclaw";
  const duplicateToolCallIds = useMemo(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const message of messages) for (const part of message.parts) {
      if (part.type !== "toolCall" || !part.toolCallId) continue;
      if (seen.has(part.toolCallId)) duplicates.add(part.toolCallId);
      else seen.add(part.toolCallId);
    }
    return duplicates;
  }, [messages]);
  const activePluginConversation = activeKey ? {
    backendId: activeBackend,
    sessionKey: activeKey,
    agentId: agentOf(activeKey),
    sessionId: listLive && !degradedBackendsRef.current.has(activeBackend)
      ? sessions.find(row => row.key === activeKey)?.sessionId : undefined,
    duplicateToolCallIds,
  } : undefined;
  const activeBackendDescriptor = chatBackendDescriptors.get(activeBackend);
  const creatableBackends = useMemo(() => sortBackendTabs(chatBackendCatalog.filter(descriptor =>
    descriptor.surfaces.agents && descriptor.agentLifecycle?.create && enabledChatBackends.includes(descriptor.id)
  )), [chatBackendCatalog, enabledChatBackends]);
  const preferredCreateBackend = creatableBackends.find(descriptor => activeKey && !activeGroupId && descriptor.id === activeBackend)
    ?? creatableBackends[0];
  const creatingBackend = createDialog?.kind === "agent"
    ? creatableBackends.find(descriptor => descriptor.id === createDialog.backendId) : undefined;
  const imageContext = useMemo(() => activeKey && activeBackendDescriptor?.surfaces.agentHarness
    ? { backendId: activeBackend, sessionKey: activeKey } : undefined,
  [activeKey, activeBackend, activeBackendDescriptor?.surfaces.agentHarness]);
  const activeLegacyHtmlPolicy = useMemo(() => activeBackendDescriptor && activeBackendDescriptor.surfaces.agentHarness !== true && activeKey
    ? { mode: "legacy-preview" as const, scope: activeKey } : "source" as const,
  [activeKey, !!activeBackendDescriptor, activeBackendDescriptor?.surfaces.agentHarness]);
  // Negotiated transport limits already arrive through the generic capability;
  // the composer never branches on a concrete backend to apply them.
  const activeCaps: ChatCapabilities | undefined = runtimeModels.data?.capabilities ?? (activeKey ? chatCaps[agentOf(activeKey)] : undefined);
  useEffect(() => {
    if (!activeKey || !activeCaps?.prewarm || !connected) return;
    const controller = new AbortController();
    // Rapid navigation should not start a process for every visited row.
    const timer = setTimeout(() => { void prewarmChatSession(activeBackend, agentOf(activeKey), activeKey, controller.signal).catch(() => {}); }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [activeKey, activeBackend, activeCaps?.prewarm, connected, runtimeModels.data?.selection.bindingId]);
  const selectableModels = useMemo(
    () => usesRuntimeModelPicker ? runtimeModels.catalog?.models ?? [] : activeCaps?.modelScope
      ? models.filter((model) => model.modelScopes?.includes(activeCaps.modelScope!))
      : activeCaps?.modelProvider
        ? models.filter((model) => model.provider === activeCaps.modelProvider)
        : models,
    [usesRuntimeModelPicker, runtimeModels.catalog?.models, activeCaps?.modelProvider, activeCaps?.modelScope, models],
  );
  // Capability discovery gates uploads, including native Service media chunks.
  const supportsActiveAttachments = supportsBackendAttachments(activeBackend, activeCaps, chatSurfacesOf(chatBackendDescriptors, activeBackend));
  const attachAccept = activeCaps?.attachments.file
    ? undefined // 任意文件
    : [activeCaps?.attachments.image ? "image/*" : "", activeCaps?.attachments.pdf ? ".pdf,application/pdf" : ""]
      .filter(Boolean).join(",");

  const {
    active,
    onPickFiles,
    onPasteImages,
    onDropFiles,
    removeAttachment,
    sttSupported,
    toggleTalk,
    slashPool,
    activeSlashCatalog,
    activeNativeSlash,
    retrySlashCatalog,
  } = useChatAttachments({
    activeKeyRef,
    capabilitiesForSession,
    backendOfSession,
    chatBackendDescriptors,
    setToast,
    t,
    attachmentsRef,
    inspectChatSendPayload,
    inputRef,
    showPayloadLimit,
    setComposerAttachments,
    activeKey,
    chatCapsRef,
    backendOfKnownAgent,
    setChatCaps,
    capsRetryRef,
    setCapsEpoch,
    capsEpoch,
    sessions,
    slashCatalogStore,
    chatCaps,
    runtimeModels,
    slashOpen,
    updateSlashMenu,
    slashCatalogs,
    setInput,
    recognitionRef,
    setListening,
    setError,
    allSessions,
    setActiveKey,
    messagesRef,
    setMessages,
    activeBackend,
    disabledBackends,
    visibleInView,
  });
  useEffect(() => {
    setInspirationChatSession(activeKey ? { backendId: activeBackend, sessionKey: activeKey } : null);
    return () => setInspirationChatSession(null);
  }, [activeKey, activeBackend]);
  useEffect(() => {
    setAdvancedModalOpen(false);
  }, [activeKey]);
  const activeSessionBoardScope = activeKey
    ? sessionBoardScopeKey(activeBackend, agentOf(activeKey), activeKey)
    : "";
  activeSessionBoardScopeRef.current = activeSessionBoardScope;
  useEffect(() => {
    setSessionBoardViewMode("chat");
    setSessionBoardStale(false);
    sessionBoardMutationEpochRef.current += 1;
    setSessionBoardMutating(false);
  }, [activeSessionBoardScope]);
  useEffect(() => {
    const key = activeKey;
    const backendId = key ? backendOfSession(key) : "";
    const agentId = key ? agentOf(key) : "";
    const epoch = ++advancedProbeEpochRef.current;
    const controller = new AbortController();
    setAdvancedProbe(null);
    if (!key || !backendId || !agentId) return () => controller.abort();
    void describeSession(backendId, agentId, key, controller.signal)
      .then((description) => {
        if (
          advancedProbeEpochRef.current === epoch
          && !controller.signal.aborted
          && activeKeyRef.current === key
        ) {
          setAdvancedProbe({ key, backendId, agentId, description });
        }
      })
      .catch(() => {
        // Capability discovery is fail-soft. A later connection/status epoch retries it.
      });
    return () => {
      controller.abort();
      advancedProbeEpochRef.current += 1;
    };
  }, [activeKey, backendOfSession, capsEpoch, connected]);
  useEffect(() => {
    const scope = activeSessionBoardScope;
    const key = activeKey;
    const backendId = key ? activeBackend : "";
    const agentId = key ? agentOf(key) : "";
    const ticket = ++sessionBoardProbeEpochRef.current;
    const controller = new AbortController();
    setSessionBoardProbe((current) => current?.scope === scope ? current : null);
    if (!scope || !key || !backendId || !agentId) {
      setSessionBoardLoading(false);
      return () => controller.abort();
    }
    setSessionBoardLoading(true);
    void getSessionBoard(backendId, agentId, key, controller.signal)
      .then((result) => {
        if (!shouldApplySessionBoardResult(
          ticket,
          sessionBoardProbeEpochRef.current,
          scope,
          activeSessionBoardScopeRef.current,
        )) return;
        if (result.snapshot && result.snapshot.sessionKey !== key) return;
        const current = sessionBoardProbeRef.current?.scope === scope
          ? sessionBoardProbeRef.current.result
          : null;
        const adopt = shouldAdoptSessionBoardRevision(current, result);
        if (adopt) setSessionBoardProbe({ scope, result });
        const retainedAfterError = !adopt && result.supported !== true && result.reason === "error"
          && canReadSessionBoard(current);
        setSessionBoardStale(retainedAfterError);
        if (adopt && !canReadSessionBoard(result)) setSessionBoardViewMode("chat");
      })
      .catch(() => {
        if (!shouldApplySessionBoardResult(
          ticket,
          sessionBoardProbeEpochRef.current,
          scope,
          activeSessionBoardScopeRef.current,
        )) return;
        const current = sessionBoardProbeRef.current?.scope === scope
          ? sessionBoardProbeRef.current.result
          : null;
        if (canReadSessionBoard(current)) setSessionBoardStale(true);
      })
      .finally(() => {
        if (shouldApplySessionBoardResult(
          ticket,
          sessionBoardProbeEpochRef.current,
          scope,
          activeSessionBoardScopeRef.current,
        )) setSessionBoardLoading(false);
      });
    return () => {
      controller.abort();
      sessionBoardProbeEpochRef.current += 1;
    };
  }, [activeBackend, activeKey, activeSessionBoardScope, capsEpoch, connected, sessionBoardReload]);

  const activeSessionBoard = sessionBoardProbe?.scope === activeSessionBoardScope
    ? sessionBoardProbe.result
    : null;
  sessionBoardProbeRef.current = sessionBoardProbe;
  activeSessionBoardRef.current = activeSessionBoard;
  sessionBoardStaleRef.current = sessionBoardStale;
  const sessionBoardForDisplay = sessionBoardStale && activeSessionBoard ? {
    ...activeSessionBoard,
    methods: {
      ...activeSessionBoard.methods,
      "board.update": false,
      "board.widget.put": false,
      "board.widget.grant": false,
    },
    capabilities: { "board-widget-put-canvas-doc": false as const },
  } : activeSessionBoard;
  const showSessionBoard = canReadSessionBoard(sessionBoardForDisplay);
  const canPinActiveCanvas = !sessionBoardStale && canPinCanvasToBoard(activeSessionBoard);
  const pinnedSessionBoardWidgets = new Set(
    activeSessionBoard?.snapshot?.widgets.map((widget) => widget.name) ?? [],
  );

  const queueSessionBoardMutation = (
    scope: string,
    mutate: () => Promise<SessionBoardResult>,
    successText: string,
  ) => {
    const ticket = ++sessionBoardMutationEpochRef.current;
    sessionBoardProbeEpochRef.current += 1;
    setSessionBoardLoading(false);
    setSessionBoardMutating(true);
    const run = async () => {
      if (activeSessionBoardScopeRef.current !== scope) return;
      if (sessionBoardStaleRef.current) throw new Error(t("chat.board.mutationUnsupported"));
      try {
        const result = await mutate();
        if (!shouldApplySessionBoardResult(
          ticket,
          sessionBoardMutationEpochRef.current,
          scope,
          activeSessionBoardScopeRef.current,
        )) return;
        if (!canReadSessionBoard(result) || result.snapshot?.sessionKey !== activeKeyRef.current) {
          throw new Error(result.reason || t("chat.board.mutationUnsupported"));
        }
        setSessionBoardProbe((current) => shouldAdoptSessionBoardRevision(
          current?.scope === scope ? current.result : null,
          result,
        ) ? { scope, result } : current);
        // board.changed arrives on a different WebSocket from this RPC. If it
        // already froze the board, this response may be older than that event;
        // only the event-triggered verified GET may clear the stale state.
        if (!sessionBoardStaleRef.current) setSessionBoardStale(false);
        const successToast = { text: successText, kind: "success" as const };
        setToast(successToast);
        setTimeout(() => setToast((current) => current === successToast ? null : current), 1800);
      } catch (error) {
        if (activeSessionBoardScopeRef.current === scope) {
          sessionBoardStaleRef.current = true;
          setSessionBoardStale(true);
        }
        throw error;
      }
    };
    const queued = sessionBoardMutationChainRef.current.then(run, run);
    sessionBoardMutationChainRef.current = queued.catch(() => undefined);
    void queued.catch((error: unknown) => {
      if (!shouldApplySessionBoardResult(
        ticket,
        sessionBoardMutationEpochRef.current,
        scope,
        activeSessionBoardScopeRef.current,
      )) return;
      const failureToast = {
        text: t("chat.board.mutationFailed", { msg: error instanceof Error ? error.message : String(error) }),
        kind: "error" as const,
      };
      setToast(failureToast);
      setTimeout(() => setToast((current) => current === failureToast ? null : current), 4200);
    }).finally(() => {
      if (ticket === sessionBoardMutationEpochRef.current) setSessionBoardMutating(false);
    });
  };

  const mutateSessionBoardLayout = (ops: SessionBoardOp[], successText: string) => {
    if (sessionBoardStale || !activeKey || !activeSessionBoardScope
      || activeSessionBoard?.methods["board.update"] !== true) return;
    const backendId = activeBackend;
    const agentId = agentOf(activeKey);
    const sessionKey = activeKey;
    queueSessionBoardMutation(
      activeSessionBoardScope,
      () => updateSessionBoard(backendId, agentId, sessionKey, ops),
      successText,
    );
  };

  const moveSessionBoardWidget = (widget: SessionBoardWidget, position: number) => {
    mutateSessionBoardLayout(
      [{ kind: "widget_move", name: widget.name, position: Math.max(0, position) }],
      t("chat.board.layoutUpdated"),
    );
  };

  const removeSessionBoardWidget = async (widget: SessionBoardWidget) => {
    const scope = activeSessionBoardScope;
    const boardRevision = activeSessionBoard?.snapshot?.revision;
    const accepted = await confirm({
      title: t("chat.board.removeConfirmTitle"),
      message: t("chat.board.removeConfirmMessage", { name: widget.title || widget.name }),
      confirmLabel: t("chat.board.remove"),
      danger: true,
    });
    const currentWidget = activeSessionBoardRef.current?.snapshot?.widgets.find(
      (candidate) => candidate.name === widget.name,
    );
    const currentBoardRevision = activeSessionBoardRef.current?.snapshot?.revision;
    if (!accepted || scope !== activeSessionBoardScopeRef.current || sessionBoardStaleRef.current
      || currentBoardRevision !== boardRevision
      || !sameSessionBoardWidgetIdentity(widget, currentWidget)) return;
    mutateSessionBoardLayout(
      [{ kind: "widget_remove", name: widget.name }],
      t("chat.board.removed"),
    );
  };

  const decideSessionBoardGrant = async (
    widget: SessionBoardWidget,
    decision: "granted" | "rejected",
  ) => {
    const scope = activeSessionBoardScope;
    const key = activeKey;
    if (!key || !scope || activeSessionBoard?.methods["board.widget.grant"] !== true || !widget.instanceId) return;
    if (decision === "granted" && !widget.accessSummary) return;
    const requestedAccess = widget.accessSummary;
    const accepted = await confirm({
      title: t(decision === "granted" ? "chat.board.grantConfirmTitle" : "chat.board.rejectConfirmTitle"),
      message: decision === "granted"
        ? <div className="chat-board-grant-confirm">
          <p>{t("chat.board.grantConfirmMessage", { name: widget.title || widget.name })}</p>
          {requestedAccess && (requestedAccess.networkOrigins.length > 0 || requestedAccess.tools.length > 0) ? <>
            {requestedAccess.networkOrigins.length > 0 ? <section>
              <strong>{t("chat.board.networkAccess", { count: requestedAccess.networkOrigins.length })}</strong>
              <ul>{requestedAccess.networkOrigins.map((origin) => <li key={origin}><code>{origin}</code></li>)}</ul>
            </section> : null}
            {requestedAccess.tools.length > 0 ? <section>
              <strong>{t("chat.board.toolAccess", { count: requestedAccess.tools.length })}</strong>
              <ul>{requestedAccess.tools.map((tool) => <li key={tool}><code>{tool}</code></li>)}</ul>
            </section> : null}
          </> : <span>{t("chat.board.noRequestedAccess")}</span>}
        </div>
        : t("chat.board.rejectConfirmMessage", { name: widget.title || widget.name }),
      confirmLabel: t(decision === "granted" ? "chat.board.allow" : "chat.board.reject"),
      danger: decision === "rejected",
    });
    const currentWidget = activeSessionBoardRef.current?.snapshot?.widgets.find(
      (candidate) => candidate.name === widget.name,
    );
    if (!accepted || scope !== activeSessionBoardScopeRef.current || sessionBoardStaleRef.current
      || !sameSessionBoardWidgetIdentity(widget, currentWidget)) return;
    const backendId = activeBackend;
    const agentId = agentOf(key);
    queueSessionBoardMutation(
      scope,
      () => grantSessionBoardWidget(backendId, agentId, key, {
        name: widget.name,
        revision: widget.revision,
        instanceId: widget.instanceId as string,
        decision,
      }),
      t(decision === "granted" ? "chat.board.granted" : "chat.board.rejected"),
    );
  };

  const pinCanvasWidget = (spec: { name: string; docId: string }) => {
    const key = activeKey;
    const scope = activeSessionBoardScope;
    if (!key || !scope || !canPinActiveCanvas) return;
    const backendId = activeBackend;
    const agentId = agentOf(key);
    queueSessionBoardMutation(
      scope,
      () => pinSessionCanvas(backendId, agentId, key, spec),
      t("chat.widgetPinned"),
    );
  };
  const activeAdvancedDescription = advancedProbe?.key === activeKey
    ? advancedProbe.description
    : null;
  const activeAdvancedMethods = activeAdvancedDescription?.methods;
  const activeRunInFlight = sending || (activeKey ? runningKeys.has(activeKey) : false);
  const activeAgentId = activeKey ? agentOf(activeKey) : null;
  const followUpsConnected = connected && (connectedBackends == null || connectedBackends.has(activeBackend))
    && !activeGroupId && (!!fixedKey || viewingPinnedChat || routerLocation.pathname === "/chat" || routerLocation.pathname === "/");
  const agentHeaderScope = JSON.stringify([activeBackend, activeKey]);
  const activeAgentHeaderPanel = agentHeaderPanel?.scope === agentHeaderScope && !immersive
    ? agentHeaderPanel.kind : null;
  const onProfileRenamed = async (nextId: string, name: string) => {
    if (!activeAgentId) return;
    Object.assign(agentNamesRef.current, createAgentNameIndex([{ id: nextId, name }]));
    commitSessions(sessionsRef.current);
    void refreshSessions().catch(() => {});
    if (nextId === activeAgentId) return;
    // Finish any prior navigation first. Follow the currently selected session
    // only if it still belongs to the renamed Agent.
    if (openingSessionRef.current) await openingSessionRef.current.catch(() => {});
    const selected = activeKeyRef.current;
    const prefix = `agent:${activeAgentId}:`;
    if (selected?.startsWith(prefix) && !activeGroupIdRef.current && !openingSessionRef.current) {
      const nextKey = `agent:${nextId}:${selected.slice(prefix.length)}`;
      ensureSessionRow(nextKey, undefined, { backendId: activeBackend, agentName: name });
      draftsRef.current.set(nextKey, inputRef.current);
      attachmentDraftsRef.current.set(nextKey, attachmentsRef.current);
      setAgentHeaderPanel(panel => panel?.scope === JSON.stringify([activeBackend, selected]) && panel.kind === "profile"
        ? { scope: JSON.stringify([activeBackend, nextKey]), kind: "profile" } : panel);
      await openSession(nextKey).catch((error: unknown) => appToast.error(error instanceof Error ? error.message : String(error)));
    }
    // Opening a session saves the draft being left under its old key.
    moveRenamedAgentDrafts(draftsRef.current, activeAgentId, nextId);
    moveRenamedAgentDrafts(attachmentDraftsRef.current, activeAgentId, nextId);
  };
  const agentArtifactsOpen = activeAgentHeaderPanel === "artifacts";
  const agentAvatarEditing = activeAgentHeaderPanel === "avatar";
  const agentProfileButtonLabel = t(agentAvatarEditing ? "chat.avatarPicker.back"
    : activeAgentHeaderPanel === "profile" ? "common.close" : "chat.agentPanelProfile");
  const backToAgentProfile = useCallback(() => {
    setAgentHeaderPanel(current => current?.scope === agentHeaderScope && current.kind === "avatar"
      ? { scope: agentHeaderScope, kind: "profile" } : current);
  }, [agentHeaderScope]);
  const toggleAgentHeaderPanel = (kind: ChatAgentPanelKind, trigger: HTMLButtonElement, instant: boolean) => {
    agentHeaderTriggerRef.current = trigger;
    setAgentHeaderInstant(instant);
    setAgentHeaderPanel(activeAgentHeaderPanel === kind ? null : { scope: agentHeaderScope, kind });
  };

  useEffect(() => {
    setAgentHeaderInstant(true);
    setAgentHeaderPanel(panel => !immersive && panel?.scope === agentHeaderScope ? panel : null);
  }, [agentHeaderScope, immersive]);
  useLayoutEffect(() => {
    if (agentAvatarEditing) agentAvatarBackRef.current?.focus({ preventScroll: true });
  }, [agentAvatarEditing]);
  useLayoutEffect(() => {
    const conversation = threadRef.current?.parentElement;
    const header = conversation?.querySelector<HTMLElement>(".chat-header");
    if (!conversation || !header || immersive || inReport) return;
    const measure = () => {
      const inset = parseFloat(getComputedStyle(header).marginTop);
      const height = `${Math.max(66, conversation.clientHeight - inset * 2)}px`;
      if (header.style.getPropertyValue("--chat-agent-panel-height") !== height) {
        header.style.setProperty("--chat-agent-panel-height", height);
      }
    };
    measure();
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => { frame = null; measure(); });
    });
    observer.observe(conversation);
    return () => { observer.disconnect(); if (frame !== null) cancelAnimationFrame(frame); };
  }, [activeKey, activeBackend, immersive, inReport]);
  useEffect(() => {
    if (!activeAgentHeaderPanel) return;
    // Base UI dialogs omit aria-modal. Toasts explicitly set it false and must not block Escape.
    const hasOpenDialog = () => document.querySelector(":is([role='dialog'], [role='alertdialog']):not([hidden], [aria-modal='false'])");
    const outside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".chat-header, [role='dialog']") || hasOpenDialog()) return;
      setAgentHeaderInstant(false);
      setAgentHeaderPanel(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented
        || hasOpenDialog() || document.querySelector(".session-menu")) return;
      if (agentAvatarEditing) {
        event.preventDefault();
        if (!agentAvatarSaving) backToAgentProfile();
        return;
      }
      setAgentHeaderInstant(true);
      setAgentHeaderPanel(null);
      agentHeaderTriggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [activeAgentHeaderPanel, agentAvatarEditing, agentAvatarSaving, backToAgentProfile]);

  const revealAttachmentFile = useCallback(async (file: { name: string; src?: string; path?: string }) => {
    try {
      if (file.path) await revealPath(file.path);
      else if (file.src) await revealAttachment(file.name, file.src);
      else throw new Error(t("chat.attachmentSourceMissing"));
    } catch (error) {
      setToast({ text: t("chat.artifactsRevealFailed", { msg: error instanceof Error ? error.message : String(error) }), kind: "error" });
      setTimeout(() => setToast(null), 2600);
    }
  }, [t]);

  useChatMarkdownImages(setLightbox);

  // A pick shows at once and writes in the background, so it never locks the picker.
  const nativeModelSelectionDisabled = activeBackendDescriptor?.surfaces.agentHarness === true && !connected;
  const latestModelPick = useRef(new Map<string, Promise<boolean>>()).current;
  const selectComposerModel = async (id: string, provider?: string, bindingId?: string, modelProviderRef?: string) => {
    if (!usesRuntimeModelPicker) { await changeModel(id, provider); return; }
    if (!active || !bindingId || nativeModelSelectionDisabled) return;
    const key = active.key;
    const pick = measureTelemetry("model_switch", backendOfSession(key),
      () => runtimeModels.select(id, bindingId, active.permissionMode ?? null,
        { modelProviderRef, activeTurn: inFlightRef.current.has(key) }), result => result ? "success" : "error");
    // Rapid picks share the final result. Refresh the roster once per conversation.
    latestModelPick.set(key, pick);
    try {
      if (!await pick || latestModelPick.get(key) !== pick) return;
      if (activeKeyRef.current === key) setPickedModel(null);
      // The write already returned the selection; capabilities and the session row follow in the background.
      void runtimeModels.refresh();
      void refreshSessions().catch(() => {});
    } finally {
      if (latestModelPick.get(key) === pick) latestModelPick.delete(key);
    }
  };
  // A conversation with no model of its own, and whose runtime marks none as its
  // default, starts on that runtime's first model, exactly as if it were picked
  // in the menu; a later manual choice replaces it. Tried once per conversation.
  const autoModelSessionsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const data = runtimeModels.data;
    if (!usesRuntimeModelPicker || !active || !data || !runtimeModels.confirmed || data.selection.model || nativeModelSelectionDisabled
      || runtimeModels.pending || autoModelSessionsRef.current.has(active.key)) return;
    if (data.runtimes.some(group => group.bindingId === data.selection.bindingId && group.unavailableSource)) return;
    const choices = data.models.filter((model) => model.bindingId === data.selection.bindingId);
    if (choices.length === 0 || choices.some((model) => model.isDefault)) return;
    autoModelSessionsRef.current.add(active.key);
    void runtimeModels.select(choices[0].id, data.selection.bindingId, active.permissionMode ?? null,
      { quiet: true, modelProviderRef: choices[0].modelProviderRef, activeTurn: inFlightRef.current.has(active.key) })
      .then((selected) => (selected ? refreshSessions() : undefined)).catch(() => {});
  }, [usesRuntimeModelPicker, active, runtimeModels, nativeModelSelectionDisabled, refreshSessions]);
  useEffect(() => {
    if (usesRuntimeModelPicker) void runtimeModels.refresh();
  }, [usesRuntimeModelPicker, runtimeModels.refresh, active?.thinkingLevel, active?.fastMode, active?.permissionMode]);
  const permissionOptions = (activeCaps?.permissions?.options ?? []).map((option) => localizePermissionMode(option, t));
  const activePermissionMode = active?.permissionMode
    || activeCaps?.permissions?.defaultMode
    || permissionOptions[0]?.id
    || "";
  const changePermissionMode = async (option: ChatPermissionModeOption) => {
    if (!activeKey) return;
    await patchSession({ permissionMode: option.id }, t("chat.labelPermission"));
  };
  const activeAgentState = active && !activeGroupId && activeAgentId
    ? agentConnectionState(activeBackend, activeAgentId) : undefined;
  const reconnectScope = JSON.stringify([activeBackend, activeAgentId]);
  useEffect(() => {
    if (activeAgentState && activeKey) chatHistoryController.markNeedsRevalidate(activeKey);
    if (!activeAgentState && failedReconnect === reconnectScope) setFailedReconnect(null);
  }, [activeAgentState, activeKey, chatHistoryController, failedReconnect, reconnectScope]);
  const reconnectCurrentAgent = async () => {
    if (!activeAgentId || activeAgentState !== "offline" || !connected) return;
    setReconnectingAgents(previous => new Set(previous).add(reconnectScope));
    setFailedReconnect(null);
    try {
      const result = await reconnectAgent(activeBackend, activeAgentId);
      if (!result.connected) setFailedReconnect(reconnectScope);
    } catch {
      setFailedReconnect(reconnectScope);
    } finally {
      await Promise.all([refreshStatusRef.current?.(), refreshSessions().catch(() => {})]);
      setReconnectingAgents(previous => {
        const next = new Set(previous);
        next.delete(reconnectScope);
        return next;
      });
    }
  };
  const activeSendReady = sendController.canSend(active?.key);
  const writerHintKey = active?.source === "codex-desktop" ? codexDesktopWriterHintKey(active.codexDesktopWriter) : null;
  const activeWriterHint = writerHintKey ? t(writerHintKey) : null;
  const activeRecoveryRequired = activeGroupId ? recoveryBackends.has(GROUP_NATIVE_BACKEND_ID)
    : active ? recoveryBackends.has(backendOfSession(active.key)) : recoveryBackends.size > 0;
  const nativeInstallBlocked = serviceNeedsApplicationsFolder
    && !disabledBackends.has(GROUP_NATIVE_BACKEND_ID) && !connectedBackends?.has(GROUP_NATIVE_BACKEND_ID);
  const showInstallNotice = nativeInstallBlocked && (!!activeGroupId || !active
    || supportsAuthoritativeOperationRecovery(chatBackendDescriptors, activeBackend, activeCaps));
  const recoveryNotice = activeRecoveryRequired
    ? `${t("settings.serviceRecoveryRequired")}. ${t("settings.serviceRecoveryHint")}` : null;
  const recoverChatService = async () => {
    if (serviceRecoveryBusyRef.current || !recoveryBackends.has(GROUP_NATIVE_BACKEND_ID)) return;
    serviceRecoveryBusyRef.current = true;
    setServiceRecoveryBusy(true);
    try {
      let status = await runShoggothBackgroundAction("repair");
      // A poisoned store must reopen and replay its journal before reads or
      // sends resume. Keychain readiness can settle just after the restart.
      for (const delay of [150, 300, 600, 1200]) {
        if (status.service.healthy && !status.service.pendingCommandsLocked) break;
        await new Promise(resolve => window.setTimeout(resolve, delay));
        status = await getShoggothProductStatus();
      }
      if (!status.service.healthy || status.service.pendingCommandsLocked) throw new Error("service recovery incomplete");
      await refreshSessions();
      await refreshStatusRef.current?.();
      await verifyPendingTrackedSends();
      if (activeKeyRef.current) await loadHistory(activeKeyRef.current, { refresh: true });
      setToast(current => current?.text === t("chat.serviceRecoveryFailed") ? null : current);
    } catch {
      await refreshStatusRef.current?.();
      setToast({ text: t("chat.serviceRecoveryFailed"), kind: "error" });
    } finally {
      serviceRecoveryBusyRef.current = false;
      setServiceRecoveryBusy(false);
    }
  };
  const recoveryAction = activeRecoveryRequired && recoveryBackends.has(GROUP_NATIVE_BACKEND_ID)
    && (activeGroupId || !active || supportsAuthoritativeOperationRecovery(chatBackendDescriptors, backendOfSession(active.key), capabilitiesForSession(active.key))) ? (
      <button type="button" disabled={!connected || serviceRecoveryBusy} aria-busy={serviceRecoveryBusy} onClick={() => void recoverChatService()}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 6.1A8 8 0 0 1 20 12M4 12a8 8 0 0 0 13.9 5.9" />
        </svg>
        <span>{t(serviceRecoveryBusy ? "chat.serviceRecovering" : "chat.recoverService")}</span>
      </button>
    ) : null;
  const recoveryCard = showInstallNotice ? (
    <ChatStatusNotice title={t("chat.openInstalledApp")} tone="warning" testId="chat-install-location-notice">
      {t("chat.openInstalledAppHint")}
    </ChatStatusNotice>
  ) : recoveryNotice ? <ChatServiceRecoveryNotice action={recoveryAction} /> : null;
  const activePendingSend = activeKey ? readPendingTrackedSends().find(entry => entry.key === activeKey) : undefined;
  const activePendingStop = activeKey ? pendingNativeStops.get(activeKey) : undefined;
  useEffect(() => {
    if (!activePendingStop) {
      setOverdueStop(undefined);
      return;
    }
    const deadlines = stopNoticeDeadlines.current;
    const deadline = deadlines.get(activePendingStop) ?? performance.now() + STOP_NOTICE_DELAY_MS;
    deadlines.set(activePendingStop, deadline);
    const timer = window.setTimeout(() => setOverdueStop(activePendingStop), Math.ceil(Math.max(0, deadline - performance.now())));
    return () => window.clearTimeout(timer);
  }, [activePendingStop]);
  const activeSupportsAuthoritativeRecovery = supportsAuthoritativeOperationRecovery(
    chatBackendDescriptors,
    activeBackend,
    activeCaps,
  );
  const nativeReceiptId = activePendingSend && (!activePendingSend.backendId
    || supportsAuthoritativeOperationRecovery(chatBackendDescriptors, activePendingSend.backendId))
    ? activePendingSend.idem : undefined;
  const observerUncertain = !!activeKey && !activePendingSend && verificationKeys.has(activeKey);
  useEffect(() => {
    if (!connected || !activeKey || activeGroupId || !activeSupportsAuthoritativeRecovery || activeRecoveryRequired
      || (!nativeReceiptId && !activePendingStop && !observerUncertain)) return;
    let canceled = false;
    let delay = 3000;
    const check = async () => {
      if (canceled || activeKeyRef.current !== activeKey
        || !supportsAuthoritativeOperationRecovery(chatBackendDescriptors, backendOfSession(activeKey), capabilitiesForSession(activeKey))) return;
      try {
        if (nativeReceiptId) await verifyPendingTrackedSends(activeKey, { pollOperationId: nativeReceiptId });
        else if (activePendingStop) await requestNativeStop(activePendingStop, true);
        else await loadHistory(activeKey, { refresh: true });
      } catch {
        // A failed read leaves the same operation available for the next check.
      } finally {
        if (!canceled) {
          delay = Math.min(delay * 2, 15000);
          timer = setTimeout(check, delay);
        }
      }
    };
    let timer = setTimeout(check, delay);
    return () => { canceled = true; clearTimeout(timer); };
  }, [connected, activeKey, activeGroupId, activeSupportsAuthoritativeRecovery, activeRecoveryRequired, nativeReceiptId, activePendingStop,
    observerUncertain, verifyPendingTrackedSends, requestNativeStop, loadHistory, backendOfSession, chatBackendDescriptors, capabilitiesForSession]);
  const stopNotice = activePendingStop && overdueStop === activePendingStop && !activeRecoveryRequired ? (
    <ChatStatusNotice title={t("chat.stopVerificationNoticeTitle")} tone="warning" className="chat-banner chat-verification-banner"
      testId="chat-stop-verification-notice" action={<button type="button" disabled={!connected || serviceRecoveryBusy}
        onClick={() => void requestNativeStop(activePendingStop, true)}>{t("chat.verifyOriginalSend")}</button>}>
      {t("chat.stopNeedsVerification")}
    </ChatStatusNotice>
  ) : null;
  const verificationNotice = activeKey && verificationKeys.has(activeKey) && !activeRecoveryRequired && !activePendingStop ? (
    <ChatStatusNotice title={t(activePendingSend && !activePendingSend.accepted ? "chat.sendVerificationNoticeTitle" : "chat.verificationNoticeTitle")} tone="warning" className="chat-banner chat-verification-banner"
      testId="chat-verification-notice" action={<button type="button" disabled={!connected || serviceRecoveryBusy}
        onClick={() => void verifyPendingTrackedSends(activeKey, { userRequestedCheck: true })}>
        {t(activePendingSend ? activePendingSend.accepted ? "chat.verifyOriginalSend" : "chat.checkSendResult" : "chat.retryObserve")}
      </button>}>
      {t(chatVerificationNoticeKey(activePendingSend))}
    </ChatStatusNotice>
  ) : null;
  const errorMessage = typeof error === "string" ? error : error?.sessionKey === activeKey ? error.message : null;
  const rawNoticeTranslated = errorMessage ? translateGatewayError(errorMessage, t) : null;
  const translatedNoticeError = rawNoticeTranslated && isBareErrorCode(rawNoticeTranslated)
    ? t("chat.gwErrors.requestFailedCode", { code: rawNoticeTranslated }) : rawNoticeTranslated;
  const connectionNotice = errorMessage ? (
    <ChatStatusNotice title={t("chat.errorNoticeTitle")} tone="error" role="alert" className="chat-banner" testId="chat-error-notice"
      onDismiss={() => setError(null)}>
      <span title={translatedNoticeError !== errorMessage ? errorMessage : undefined}>{translatedNoticeError}</span>
    </ChatStatusNotice>
  ) : !connected ? (
    <ChatStatusNotice title={t(everConnected ? "chat.reconnectingBanner" : "chat.connecting")} className="chat-banner" testId="chat-connection-notice" />
  ) : null;
  const agentNotice = connected && active && activeAgentState ? (
    <ChatStatusNotice testId="chat-agent-reconnect-notice" className="chat-banner"
      title={t(activeAgentState === "connecting" ? "chat.agentConnecting"
        : failedReconnect === reconnectScope ? "chat.agentReconnectFailed" : "chat.agentOffline", { name: sessionName(active) })}
      tone={activeAgentState === "connecting" ? "info" : "warning"}
      action={<button type="button" disabled={activeAgentState === "connecting"} onClick={() => void reconnectCurrentAgent()}>
        {t(activeAgentState === "connecting" ? "chat.connecting" : "settings.reconnect")}
      </button>} />
  ) : null;
  const statusNotices = recoveryCard || ((agentNotice || connectionNotice || verificationNotice || stopNotice)
    ? <>{agentNotice}{connectionNotice}{verificationNotice}{stopNotice}</> : null);
  useEffect(() => {
    if (!connected || active?.source !== "codex-desktop") return;
    const timer = window.setInterval(() => { void refreshSessions().catch(() => {}); }, 5000);
    return () => window.clearInterval(timer);
  }, [connected, active?.key, active?.source, refreshSessions]);
  const activeRecoveryHint = !active || canSendActiveSession(active.key)
    ? null
    : activeBackendDescriptor?.connectionMode === "managed-service"
      ? t("chat.hermesConnecting")
      : activeBackendDescriptor?.connectionMode === "builtin-service"
          || activeBackendDescriptor?.connectionMode === "native-runtime"
        ? t("chat.backendRecovering", { backend: activeBackendDescriptor.name })
        : null;

  // composer 选择器显示「最近实际在用」的模型：OpenClaw 的 plan 可能逐条把请求路由/
  // 降级到不同底层模型，每条回答都记录了自己实际用的 model（与 footer 同一个值）。
  const lastAssistantModel = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === "assistant" && m.model && m.model !== "gateway-injected") return m.model;
    }
    return null;
  }, [messages]);
  const inheritedRuntimeDefault = useMemo(
    () => active?.model
      ? undefined
      : defaultModelForScope(selectableModels, activeCaps?.modelScope),
    [active?.model, activeCaps?.modelScope, selectableModels],
  );
  // 优先级：用户刚手动选的 > 最近回答的实际模型 > 会话配置模型 > 原生运行时默认模型。
  const displayModel = usesRuntimeModelPicker
    ? composerChoice.model
    : pickedModel ?? lastAssistantModel ?? active?.model ?? inheritedRuntimeDefault?.id ?? "";
  const displayModelProvider = active?.modelProvider ?? inheritedRuntimeDefault?.provider;
  const { row: displayedRuntimeModel, bindingId: displayBindingId, modelProviderRef: displayModelProviderRef } = composerChoice;
  // 新回答回来后让位给实际模型；切换会话时重置手动选择。
  useEffect(() => {
    setPickedModel(null);
  }, [lastAssistantModel, activeKey]);

  // Queue admission remains internal; a queued conversation keeps its normal preview.
  const isSessionRunning = useCallback((key: string) =>
    runningKeys.has(key) && runStatusBySessionRef.current.get(key) !== "queued", [runningKeys]);
  // A cached session is not evidence that this backend has connected in this page.
  // Only a successful status sample can distinguish cold startup from a later loss.
  // Confirmed storage faults keep their separate recovery notice and send gate.
  const statusOf = (key: string): LiveStatus => {
    const backend = backendOfSession(key);
    if (nativeInstallBlocked && supportsAuthoritativeOperationRecovery(chatBackendDescriptors, backend)) return "offline";
    if (disabledBackends.has(backend) || recoveryBackends.has(backend)) return "offline";
    if (!connected) return everConnected ? "reconnecting" : "connecting";
    const agentState = agentConnectionState(backend, agentOf(key));
    if (agentState) return agentState;
    if (startingBackends.has(backend) || !connectedBackends?.has(backend)) {
      return connectedOnceBackendsRef.current.has(backend) ? "reconnecting" : "connecting";
    }
    return isSessionRunning(key) ? "running" : "online";
  };
  const activeHeaderStatus = active ? statusOf(active.key) : null;
  // Pretty label for a thinking level (off→Off, xhigh→Extra high, …); unknown
  // levels fall back to capitalized raw so a newer gateway level still renders.
  const thinkLabel = (lvl: string) =>
    t(`chat.thinkLevel.${lvl}`, {
      defaultValue: THINK_LEVEL_LABELS[lvl] ?? lvl.charAt(0).toUpperCase() + lvl.slice(1),
    });
  // Compute anonymous identities before hiding/folding messages, so deleting one
  // duplicate cannot change another's key. Keep backend ids intact for search/fork.
  const visibleInputMessages = useMemo(() => projectInputReports(messages,
    liveReports?.key === activeKey ? liveReports.reports : undefined,
    answeringInput?.key === activeKey ? answeringInput.pair : undefined), [messages, activeKey, liveReports, answeringInput]);
  const voiceTurns = companion?.voiceTurns;
  const conversation = useMemo(() => voiceTurns && companionMessages(visibleInputMessages, voiceTurns),
    [visibleInputMessages, voiceTurns]);
  const displayMessages = useMemo(() => panel && conversation ? withCompanionQuestion(conversation.chat, panel) : visibleInputMessages,
    [visibleInputMessages, panel, conversation]);
  const actionableMessages = useMemo(() => keyedChatMessages(displayMessages).map(({ item, key }) => ({
    ...item,
    actionId: item.id || (item.pending || item.divider || item.notice ? undefined : `local:${key}`),
  })), [displayMessages]);
  // Retain transcript snapshots for recovery/search, but render plans only above the input.
  const historyPlan = useMemo(() => latestChatPlan(messages), [messages]);
  const activePlan = activeKey ? pendingPlanRef.current.get(activeKey) ?? historyPlan : [];
  const planTurnKey = useMemo(() => {
    for (let i = actionableMessages.length - 1; i >= 0; i--) {
      const message = actionableMessages[i];
      if (message.role === "user" || message.divider || message.notice || message.local) {
        return message.actionId ?? JSON.stringify([message.ts, message.parts, message.divider, message.notice]);
      }
    }
    return "initial";
  }, [actionableMessages]);
  const planSource = activePlan.some(entry => entry.progressRevision !== undefined) ? "progress" : "turn";
  const planScope = `${planSource}:${planLifetimesRef.current.get(`${planSource}:${activeKey}`) ?? 0}:${planSource === "turn" ? planTurnKey : "card"}`;
  const planDock = activeKey && activePlan.length && dismissedPlans[activeKey] !== planScope ? (
    <ChatPlanDock key={activeKey} entries={activePlan} expanded={expandedPlans[activeKey] ?? false}
      onToggle={() => setExpandedPlans((previous) => ({ ...previous, [activeKey]: !previous[activeKey] }))}
      onDismiss={() => {
        setDismissedPlans(previous => ({ ...previous, [activeKey]: planScope }));
        focusComposer();
      }} />
  ) : null;

  useLayoutEffect(() => {
    const thread = threadRef.current;
    const dock = thread?.parentElement?.querySelector<HTMLElement>(".chat-botdock");
    if (!thread || !dock || !normalComposer) return;
    const headerRow = thread.parentElement?.querySelector<HTMLElement>(".chat-header__row");
    // Exclude the optional jump pill: its visibility must not move its own measurement boundary.
    const measure = () => {
      const input = dock.querySelector<HTMLElement>(".chat-composer");
      if (!input) return;
      const requests = dock.querySelector<HTMLElement>("[data-mcp-connection-requests]");
      const plan = dock.querySelector<HTMLElement>("[data-chat-plan-dock]");
      const bounds = thread.getBoundingClientRect();
      const headerBottom = headerRow?.getBoundingClientRect().bottom ?? bounds.top + 116;
      const space = Math.max(0, input.getBoundingClientRect().top - headerBottom);
      if (plan) {
        const requestsHeight = requests ? plan.getBoundingClientRect().top - requests.getBoundingClientRect().top : 0;
        dock.style.setProperty("--chat-plan-body-max", `${Math.max(24, Math.floor(space - 56 - requestsHeight - Math.min(220, space * .7)))}px`);
      }
      const top = (requests ?? plan ?? input).getBoundingClientRect().top;
      const clearance = Math.max(0, Math.ceil(bounds.bottom - top));
      const value = `${clearance}px`;
      if (thread.parentElement?.style.getPropertyValue("--chat-fade-bottom") === value) return;
      const wasAtBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 32;
      thread.parentElement?.style.setProperty("--chat-fade-bottom", value);
      if (wasAtBottom || (atBottomRef.current && replyScroll.limited)) replyScroll.follow(thread);
      updateJumpVisibility();
    };
    measure();
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => { frame = null; measure(); });
    });
    observer.observe(dock);
    observer.observe(thread);
    if (headerRow) observer.observe(headerRow);
    return () => { observer.disconnect(); if (frame !== null) cancelAnimationFrame(frame); };
  }, [activeKey, normalComposer, inReport, report.expanded, sessionBoardViewMode, replyScroll, updateJumpVisibility]);
  const groups = useMemo(
    () => {
      const grouped = groupMessages(
        collapseErrorRuns(
          // R339:先吸收已完成回合的过程为 timeline part,再折叠错误重复。
          // lastTurnStepsRef 是 ref(不进 deps):final 后的 loadHistory 会 setMessages,
          // 本 memo 随之重算并读到最新留档,时序天然成立。
          absorbTurnTimelines(
            chatMessagesWithoutPlans(actionableMessages.filter((m) => !(m.actionId && hiddenIds.has(m.actionId)) && !isHeartbeatNoise(m) && m.automation !== "continuation")),
            lastTurnStepsRef.current.get(activeKeyRef.current || ""),
            liveTimelinesRef.current.get(activeKeyRef.current || ""),
          ),
        ),
        readChatExcerpts(activeKey),
        backgroundTasks?.key === activeKey ? backgroundTasks.tasks : undefined,
      );
      // Keep hidden inter-session inputs through turn folding/grouping so they still
      // separate adjacent assistant turns, then remove only their visual projection.
      return grouped.flatMap((group) => {
        const msgs = group.msgs.filter(
          (message) => !isInterSessionUserMessage(message, msgText(message))
            && !isScheduledCronUserMessage(message, msgText(message)),
        );
        return msgs.length > 0 ? [{ ...group, msgs, ts: msgs[0].ts }] : [];
      });
    },
    [actionableMessages, hiddenIds, activeKey, backgroundTasks],
  );
  // The thread only has its explicit pinned-only filter. Global search lives in
  // a modal and never mutates the active message projection.
  const shownGroups = useMemo(
    () => MESSAGE_PINNING_ENABLED && pinnedOnly
      ? groups.filter((g) => g.msgs.some((m) => m.actionId && pinnedIds.has(m.actionId)))
      : groups,
    [groups, pinnedOnly, pinnedIds],
  );

  const {
    retryErrorGroup,
    renderErrorRecovery,
    compactContext,
    pinGroup,
    unpinId,
    quoteGroup,
    quotePage,
    scrollToMessage,
    jumpToQuoted,
    openMenu,
    closeMenu,
    forkFromEntry,
    exportChat,
  } = useChatMessageActions({
    getDeferredDerived: () => ({ footerActivityFor, activityByOwner, keyedShownGroups, groupInternalKeys }),
    activeKeyRef,
    sendController,
    inFlightRef,
    messages,
    recentSendRef,
    sendChatMessage,
    setToast,
    t,
    activeBackendDescriptor,
    activeAgentId,
    chatBackendDescriptors,
    activeBackend,
    activeCaps,
    startingContextRecoveries,
    activeKey,
    setStartingContextRecoveries,
    i18n,
    loadHistory,
    messagesRef,
    historyPager,
    prepareHistoryMessages,
    inputRef,
    restoredRecoveryRef,
    setInput,
    setComposerAttachments,
    immersiveRef,
    immersiveModelButtonRef,
    modelButtonRef,
    setModelRecovery,
    focusComposer,
    nativeModelSelectionDisabled,
    usesRuntimeModelPicker,
    canDispatchComposerMessage,
    pinnedIds,
    setPinnedIds,
    groups,
    setPinNavIndex,
    setPinnedOnly,
    setMenu,
    setQuote,
    visibleComposerEl,
    backendOfSession,
    capabilitiesForSession,
    cancelInitialScroll,
    groupRefs,
    activeGroupIdRef,
    active,
    menu,
    sessionsRef,
    forkRequestEpochRef,
    ensureSessionRow,
    openSession,
    draftsRef,
    composerRef,
  });
  // Export button was removed from the composer to match the Figma design, but the
  // logic is intentionally kept for future re-wiring. Reference it so noUnusedLocals
  // stays happy without deleting the feature.
  void exportChat;

  const startReportChat = async () => {
    if (!pinnedReport || !replacementKey || creatingReportChat || !connected) return;
    const { agentId, backendId, slot } = pinnedReport;
    setCreatingReportChat(true);
    try {
      // No parent: the previously active agent's model and permissions must not leak into this chat.
      const res = await send("sessions.create", { agentId });
      const key = res?.payload?.key;
      if (typeof key !== "string" || agentOf(key) !== agentId) throw new Error(t("chat.createSessionNoKey"));
      try { localStorage.setItem(replacementKey, key); } catch { /* Still usable in this view. */ }
      if (!slot.isConnected) return;
      ensureSessionRow(key, Date.now(), { backendId, agentId, kind: "direct", permissionMode: res.payload.permissionMode });
      setOpenGroup(null);
      await openSession(key);
      if (!slot.isConnected || activeKeyRef.current !== key) return;
      // Only expose the binding after the history switch commits. A second
      // open during that switch would clear the initial Page quote.
      setCreatedReportChat({ host: pinnedReport, key });
      report.setExpanded(true);
      quotePage({ key, part: pinnedReport });
    } catch (error) {
      if (slot.isConnected) appToast.error(t("chat.createSessionFailed", { msg: error instanceof Error ? error.message : String(error) }));
    } finally { setCreatingReportChat(false); }
  };

  const askAboutExcerpt = useCallback<AskAboutExcerpt>((selection, text) => {
    if (activeKey && activeKey === activeKeyRef.current && !activeGroupIdRef.current) {
      setNewSideChat({ key: activeKey, selection, text });
    }
  }, [activeKey]);
  const onAsk = activeCaps?.backgroundChat && (active?.kind === "direct" || active?.kind === "cron")
    ? askAboutExcerpt : undefined;
  const excerptScope = activeGroupId ? null : activeKey;

  const {
    activityByOwner,
    liveTurn,
    footerActivityFor,
    keyedShownGroups,
    immersiveMessages,
    immersiveLive,
    immersivePhase,
    pinnedList,
    effortControl,
    effortControlKey,
    openTaskDetails,
    modalTimeline,
    modalSteps,
    modalTiming,
    modalStatus,
    keyedThreadGroups,
    standaloneActivityFor,
    liveBubble,
    messageNavigation,
    locateChatMessage,
    latestAssistantMessageKeys,
    latestUserMessageKey,
    latestReplyMessages,
    renderGroupContinuation,
    renderBackgroundTasks,
  } = useChatDerivedState({
    groups,
    pinnedIds,
    activeKey,
    liveTimelinesRef,
    observedRunBySessionRef,
    liveStepsFor,
    subagentActivity,
    subagentRevision,
    shownGroups,
    activeRunInFlight,
    runWaitBySession,
    openTimelineModal,
    timelineModal,
    sendSeq,
    inReport,
    reportExpanded: report.expanded,
    excerptScope,
    historyVisible,
    activeGroupId,
    immersive,
    activeAgentHeaderPanel,
    showSessionBoard,
    sessionBoardViewMode,
    t,
    clearLocatedMessageRef,
    threadRef,
    groupRefs,
    cancelInitialScroll,
    prependAnchorRef,
    unreadLandingRef,
    setUnreadAnchor,
    atBottomRef,
    replyScroll,
    settledKeyRef,
    unreadScrollCleanupRef,
    updateJumpVisibility,
    pendingSearchJump,
    historyLoaded,
    openingSessionRef,
    pendingSearchJumpKeyRef,
    searchJumpRequestTokenRef,
    setPendingSearchJump,
    latestMessagePartsRef,
    followNewContent,
    setToast,
    send,
    prepareHistoryMessages,
    searchJumpTokenRef,
    activeKeyRef,
    decorateHistoryWithLiveState,
    archivePrefixRef,
    archivePagesRef,
    archiveGenerationRef,
    historyPager,
    earlierHistoryRef,
    setEarlierHistory,
    setArchive,
    messagesRef,
    setMessages,
    historyLoadedRef,
    historyVisibleRef,
    setHistoryLoaded,
    setHistoryVisible,
    setHistoryError,
    searchHistoryWindowKeyRef,
    groupChatEnabled,
    refreshGroupChats,
    activeGroupIdRef,
    setImmersive,
    setOpenGroup,
    chatCaps,
    setBackgroundTasks,
    backgroundRevision,
    backgroundPoll,
    backgroundTasks,
    setBackgroundPoll,
    setOpenBackgroundTask,
    activeBackend,
    unreadAnchor,
    renderErrorRecovery,
    retryErrorGroup,
    compactContext,
    copyText,
    quoteGroup,
    deleteGroup,
    openMenu,
    imageContext,
    activeLegacyHtmlPolicy,
    jumpToQuoted,
    pinGroup,
    messages,
    activeBackendDescriptor,
    usesRuntimeModelPicker,
    nativeModelSelectionDisabled,
    active,
    backendOfSession,
    connected,
    connectedBackends,
    sending,
    startingBackends,
    displayedRuntimeModel,
    selectableModels,
    inheritedRuntimeDefault,
    chatBackendDescriptors,
    xhighOk,
    runtimeModels,
    thinkLabel,
    fastByKey,
    patchSession,
    sessionsRef,
    setFastByKey,
    displayBindingId,
    displayModelProviderRef,
    setXhighOk,
    panel,
    activeAgentState,
    fixedKey,
    scrollThreadToBottom,
  });
  const {
    sidebarReadsStarted,
    loadMoreGlobalSearch,
    activeRealPreview,
    agents,
    chatList,
    agentListRef,
    updateAgentListFade,
    activeAgentSessions,
    mainSessionKey,
    sessionMenuRows,
    contextIndicator,
  } = useChatSidebarData({
    globalSearchQuery,
    globalSearchTokenRef,
    globalSearchMoreAbortRef,
    globalSearchOpen,
    setGlobalSearch,
    globalSearch,
    globalSearchResultsRef,
    globalSearchSentinelRef,
    messages,
    activeKey,
    historyLoaded,
    recordHistoryPreview,
    groupInternalKeys,
    pinnedReport,
    connected,
    historyVisible,
    historyError,
    activeGroupId,
    send,
    unreadState,
    unreadReady,
    listLive,
    sessions,
    runningKeys,
    unreadStateRef,
    sessionsRef,
    observeReply,
    agentRoster,
    interactiveRunsRef,
    realTimes,
    realTimeBounds,
    chosenSessions,
    previewTimes,
    attentionByKey,
    backgroundApprovals,
    isSessionRunning,
    showSessionUnread,
    disabledBackends,
    backendOfKnownAgent,
    backendOfSession,
    fixedKey,
    routerNavigate,
    sessionOpenIntentRef,
    openingSessionRef,
    groupChats,
    activeAgentId,
    t,
    activeBackendDescriptor,
    active,
    activeRunInFlight,
    observedNativeRunBySessionRef,
    earlierHistory,
    searchHistoryWindowKeyRef,
    viewedSessionKey,
    activeAgentHeaderPanel,
    activeBackend,
    canDispatchComposerMessage,
    gatewayCompactions,
    runWaitBySession,
    compactContext,
    activeCaps,
    chatBackendDescriptors,
    compactGatewaySession,
    activeKeyRef,
    syntheticRowsRef,
    chatHistoryController,
    ensureSessionRow,
    openSession,
    realTimeFetchedRef,
    setRealTimes,
    setRealTimeBounds,
    mainActivityProbedRef,
    bumpSession,
  });


  return renderChatPageView({
    slashOpen,
    slashMode,
    t,
    activeSlashCatalog,
    activeNativeSlash,
    retrySlashCatalog,
    slashItems,
    slashIndex,
    setSlashIndex,
    applySlashCommand,
    slashArgItems,
    slashArgCmd,
    applySlashArg,
    menu,
    activeKey,
    newSideChat,
    openBackgroundTask,
    activeGroupId,
    excerpts,
    backgroundTasks,
    openTaskDetails,
    activeCaps,
    active,
    setNewSideChat,
    activeAdvancedMethods,
    globalSearchTokenRef,
    globalSearchMoreAbortRef,
    setGlobalSearchOpen,
    setGlobalSearchQuery,
    setGlobalSearch,
    historyLoaded,
    earlierHistory,
    searchHistoryWindowKeyRef,
    loadEarlierHistory,
    unreadAnchor,
    historyBoundaryKey,
    chatBackendDescriptors,
    backendOfSession,
    archive,
    maybeLoadArchive,
    showInstallNotice,
    historyError,
    activeRecoveryHint,
    setHistoryError,
    activeKeyRef,
    loadHistory,
    historyVisible,
    activeQueue,
    reclaimQueued,
    canSteerQueued,
    steerQueued,
    removeQueued,
    queueSendable,
    clearQueue,
    activeRunInFlight,
    activeSendReady,
    activeRecoveryRequired,
    activePendingStop,
    verificationKeys,
    connected,
    input,
    promptAttentionByKey,
    attachments,
    quotedAttachmentsForSession,
    capabilitiesForSession,
    canSteerSession,
    runStatusBySessionRef,
    steeringCapabilitiesForSession,
    openCitedIdea,
    imageContext,
    citedIdea,
    citedIdeaOpen,
    setCitedIdeaOpen,
    setCitedIdea,
    setBackgroundPoll,
    backgroundRevision,
    setBackgroundApprovalRevision,
    setOpenBackgroundTask,
    advancedProbe,
    advancedModalOpen,
    setAdvancedModalOpen,
    globalSearchOpen,
    agents,
    globalSearchQuery,
    globalSearchResultsRef,
    globalSearch,
    allSessions,
    sessions,
    setOpenGroup,
    groupChats,
    refreshGroupChats,
    setAgentHeaderPanel,
    setSessionBoardViewMode,
    setPinnedOnly,
    cancelInitialScroll,
    searchJumpTokenRef,
    pendingSearchJumpKeyRef,
    searchJumpRequestTokenRef,
    setPendingSearchJump,
    ensureSessionRow,
    openingSessionRef,
    openSession,
    sessionOpenIntentRef,
    globalSearchSentinelRef,
    loadMoreGlobalSearch,
    modalTimeline,
    modalSteps,
    modalTiming,
    modalStatus,
    activePluginConversation,
    setTimelineModal,
    lightbox,
    setLightbox,
    groupMemberConnection,
    preferredCreateBackend,
    setCreateDialog,
    groupChatEnabled,
    agentListRef,
    updateAgentListFade,
    chatList,
    activeAgentId,
    setAgentMenu,
    backendOfKnownAgent,
    avatarVersion,
    listLive,
    activeRealPreview,
    previews,
    groupCacheScope,
    groupPanelCache,
    chatBackendCatalog,
    currentGroup,
    recoveryCard,
    showSessionBoard,
    sessionBoardViewMode,
    toast,
    setToast,
    activeAgentHeaderPanel,
    agentHeaderInstant,
    agentAvatarBackRef,
    agentProfileButtonLabel,
    agentAvatarEditing,
    agentAvatarSaving,
    backToAgentProfile,
    toggleAgentHeaderPanel,
    activeHeaderStatus,
    activeAgentSessions,
    mainSessionKey,
    sessionMenuRows,
    createChatSession,
    sendChatMessage,
    activeBackend,
    refreshSessions,
    agentArtifactsOpen,
    routerNavigate,
    setImmersive,
    agentHeaderPanelMounted,
    agentHeaderScope,
    activeBackendDescriptor,
    onProfileRenamed,
    setAgentAvatarSaving,
    setAvatarVersion,
    pinnedList,
    pinNavIndex,
    setPinNavIndex,
    scrollToMessage,
    unpinId,
    pinnedOnly,
    threadRef,
    onThreadScroll,
    onThreadHistoryInput,
    stoppedScrollKeyRef,
    keyedThreadGroups,
    standaloneActivityFor,
    footerActivityFor,
    openTimelineModal,
    respondPrompt,
    liveTurn,
    liveBubble,
    runWaitBySession,
    groupRefs,
    openMenu,
    revealAttachmentFile,
    activeLegacyHtmlPolicy,
    sendCanvasWidgetPrompt,
    canPinActiveCanvas,
    pinnedSessionBoardWidgets,
    sessionBoardMutating,
    pinCanvasWidget,
    jumpToQuoted,
    latestUserMessageKey,
    latestAssistantMessageKeys,
    latestReplyMessages,
    renderGroupContinuation,
    renderBackgroundTasks,
    sending,
    retryErrorGroup,
    renderErrorRecovery,
    compactContext,
    copyText,
    quoteGroup,
    pinnedIds,
    pinGroup,
    deleteGroup,
    routerLocation,
    immersive,
    messageNavigation,
    historyPager,
    locateChatMessage,
    activeSessionBoardScope,
    sessionBoardForDisplay,
    capsEpoch,
    sessionBoardLoading,
    sessionBoardStale,
    setSessionBoardReload,
    moveSessionBoardWidget,
    removeSessionBoardWidget,
    decideSessionBoardGrant,
    showJump,
    jumpToLatest,
    sidebarReadsStarted,
    planDock,
    supportsActiveAttachments,
    onDropFiles,
    quote,
    setQuote,
    removeAttachment,
    composerRef,
    activeWriterHint,
    onPasteImages,
    composerChange,
    composerKeyDown,
    fileInputRef,
    attachAccept,
    onPickFiles,
    modelButtonRef,
    usesRuntimeModelPicker,
    selectableModels,
    runtimeModels,
    displayModel,
    displayModelProvider,
    displayBindingId,
    displayModelProviderRef,
    selectComposerModel,
    modelsLoading,
    modelsError,
    refreshModelMenu,
    nativeModelSelectionDisabled,
    recoveryRequiredTokens,
    dismissModelRecovery,
    effortControl,
    effortControlKey,
    permissionOptions,
    activePermissionMode,
    changePermissionMode,
    contextIndicator,
    abortActive,
    serviceRecoveryBusy,
    sendController,
    submit,
    draftExcerpts,
    statusNotices,
    agentMenu,
    creatingBackend,
    createDialog,
    closeMenu,
    activeGroupIdRef,
    quotePage,
    runningKeys,
    forkFromEntry,
    immersivePhase,
    immersiveLive,
    sendSeq,
    setHistoryBoundaryKey,
    immersiveInputRef,
    recoveryNotice,
    statusOf,
    refreshChat,
    renameSessionTo,
    deleteActiveSession,
    immersiveMessages,
    immersiveModelButtonRef,
    listening,
    toggleTalk,
    sttSupported,
    activeAgentState,
    companion,
    panel,
    conversation,
    fixedKey,
    chatBackendScopeKey,
    enabledChatBackends,
    followUpsConnected,
    messages,
    agentConnectionState,
    viewedSessionKey,
    pinnedReport,
    pinned,
    pinnedKey,
    needsReportRefresh,
    creatingReportChat,
    startReportChat,
    report,
    taskReport,
    inReport,
    viewingPinnedChat,
    normalComposer,
    watchPrompts,
    setWatchPrompts,
    onAsk,
    excerptScope,
    backgroundApprovals,
    disabledBackends,
    degradedBackendsRef,
    send,
    appToast,
  });
}

export default function ChatPage({ testDeps, serviceNeedsApplicationsFolder = false, pinnedReport }: {
  testDeps?: ChatPageTestDeps;
  serviceNeedsApplicationsFolder?: boolean;
  pinnedReport?: PinnedReportHost | null;
} = {}) {
  return testDeps ? <ChatPageHistoryFixture deps={testDeps} /> : <ChatPageApp serviceNeedsApplicationsFolder={serviceNeedsApplicationsFolder} pinnedReport={pinnedReport} />;
}
