// Extracted renderChatPageView view from ChatPageApp.
import { Fragment,Suspense,lazy,type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Menu } from "@base-ui/react/menu";
import ScrollBlur from "../../components/ScrollBlur";
import { ChatReportOpenContext, ReportChatSurface } from "../../components/ChatReport";
import ChatPromptCard from "../ChatPromptCard";
import { acknowledgeDashboardPrompt } from "../../lib/dashboardPromptResponses";
import BackgroundTaskCard from "../chat-background-task/BackgroundTaskCard";
import { formatChatTime as absTime } from "../../lib/chatTime";
import ChatContextUsage from "../../components/ChatContextUsage";
import ChatToast from "../../components/ChatToast";
import { compactConversation } from "../../api/client";
import ChatSelectionTools from "../ChatSelectionTools";
import { parseChatAnnotations } from "../../lib/chatAnnotations";
import { ChatInspirationOpenContext } from "../../components/ChatMarkdown";
import McpApprovalTarget from "../../components/McpApprovalTarget";
import { ChatMediaContext } from "../../components/ChatMediaContext";
import { prependChatQuote } from "../../lib/chatRuntime";
import { ChatCronProvider, ChatCronStatus } from "../ChatCronStatus";
import { FollowUpChatProvider } from "../ChatFollowUpContext";
import { companionLog } from "../CompanionVoiceLog";
import AgentAvatarView from "../../components/AgentAvatar";
import { translateSlashDescription } from "../../lib/slashDescription";
import { slashDescriptionDisplayText } from "../../i18n/slashDescriptions";
import {
CATEGORY_LABELS
} from "../../lib/slashCommands";
import { translateGatewayError } from "../../lib/gatewayErrors";
import ChatModelMenu from "../ChatModelMenu";
import ChatSessionMenu from "../ChatSessionMenu";
import ChatMessageNavigator from "../ChatMessageNavigator";
import headerPanelCloseIcon from "../../assets/figma/group-chat/group-details-close.svg";
import headerFilesIcon from "../../assets/figma/group-chat/group-files-trigger.svg";
import headerAgentIcon from "../../assets/figma/chat-header/agent.svg";
import headerCronIcon from "../../assets/figma/chat-header/cron.svg";
import headerNoteIcon from "../../assets/figma/chat-header/note.svg";
import Modal from "../../components/Modal";
import {
forkEntryIdAt
} from "../chat-session-advanced/sessionAdvancedModel";
import FusionLoader from "../../components/FusionLoader";
import ChatTypingText from "../../components/ChatTypingText";
import { isVisibleSession } from "../../lib/sessionKind";
import {
supportsSessionArchive
} from "./chatCapabilities";
import ChatPermissionMenu from "../ChatPermissionMenu";
import ChatThinkFastMenu from "../ChatThinkFastMenu";
import { IconSend,IconClip,IconRemoveAttachment,IconSearch,IconPlus,IconStop } from "../chatIcons";
import ChatComposerTextarea from "../ChatComposerTextarea";
import ChatComposerQuote from "../ChatComposerQuote";
import { ChatFileLabel } from "../../components/ChatFileButton";
import { GroupChatAvatar } from "../GroupChatAvatar";
import { GroupMemberConnectionContext } from "../GroupMemberAvatar";
import { ChatMessageContextMenu,ChatPinnedMessages } from "../ChatMessageActions";
import { GROUP_MEMBER_BACKEND_IDS,groupChatActivity,groupChatPreview } from "../../lib/groupChat";
const BackgroundTaskModal = lazy(() => import("../chat-background-task/BackgroundTaskModal"));
const ChatMediaLightbox = lazy(() => import("../../components/ChatMediaLightbox"));
const ChatInspirationDetail = lazy(() => import("../InspirationThread").then(({ IdeaDetail }) => ({ default: IdeaDetail })));
const AgentCreateModal = lazy(() => import("../agents/AgentCreateModal"));
const ChatAgentPanel = lazy(() => import("../ChatAgentPanel"));
const ChatConnectionRequests = lazy(() => import("../../components/ComposioWatchRequests"));
const SessionAdvancedModal = lazy(() => import("../chat-session-advanced/SessionAdvancedModal"));
const SessionBoardView = lazy(() => import("../chat-session-board/SessionBoardView"));
const ImmersiveChat = lazy(() => import("../immersive/ImmersiveChat"));
const GroupChatPanel = lazy(() => import("../GroupChatPanel"));
const GroupChatCreateModal = lazy(() => import("../GroupChatCreateModal"));
const CompanionApprovalInbox = lazy(() => import("../../components/McpApprovalInbox"));

import { RuntimeResumeNotice } from "../../components/RuntimeFeatureNotice";

import {
SHOW_SESSION_FORK,
SHOW_CHAT_CONTEXT_USAGE,globalSearchHitIdentity,agentOf,chatAgentDisplayName,sessionName,
sessionSub,friendlySessionLabel,relTime,groupSnippet
} from "./chatMessageModel";
import {
ChatAgentArtifacts,QuoteImages,IconImmersive,
IconFork,
SlashIcon,ChatThreadView,
ChatProcessDialog,BackgroundTaskConversation
} from "./ChatThreadView";


export interface RenderChatPageViewParams {
  slashOpen: any;
  slashMode: any;
  t: any;
  activeSlashCatalog: any;
  activeNativeSlash: any;
  retrySlashCatalog: any;
  slashItems: any;
  slashIndex: any;
  setSlashIndex: any;
  applySlashCommand: any;
  slashArgItems: any;
  slashArgCmd: any;
  applySlashArg: any;
  menu: any;
  activeKey: any;
  newSideChat: any;
  openBackgroundTask: any;
  activeGroupId: any;
  excerpts: any;
  backgroundTasks: any;
  openTaskDetails: any;
  activeCaps: any;
  active: any;
  setNewSideChat: any;
  activeAdvancedMethods: any;
  globalSearchTokenRef: any;
  globalSearchMoreAbortRef: any;
  setGlobalSearchOpen: any;
  setGlobalSearchQuery: any;
  setGlobalSearch: any;
  historyLoaded: any;
  earlierHistory: any;
  searchHistoryWindowKeyRef: any;
  loadEarlierHistory: any;
  unreadAnchor: any;
  historyBoundaryKey: any;
  chatBackendDescriptors: any;
  backendOfSession: any;
  archive: any;
  maybeLoadArchive: any;
  showInstallNotice: any;
  historyError: any;
  activeRecoveryHint: any;
  setHistoryError: any;
  activeKeyRef: any;
  loadHistory: any;
  historyVisible: any;
  activeQueue: any;
  reclaimQueued: any;
  canSteerQueued: any;
  steerQueued: any;
  removeQueued: any;
  queueSendable: any;
  clearQueue: any;
  activeRunInFlight: any;
  activeSendReady: any;
  activeRecoveryRequired: any;
  activePendingStop: any;
  verificationKeys: any;
  connected: any;
  input: any;
  promptAttentionByKey: any;
  attachments: any;
  quotedAttachmentsForSession: any;
  capabilitiesForSession: any;
  canSteerSession: any;
  runStatusBySessionRef: any;
  steeringCapabilitiesForSession: any;
  openCitedIdea: any;
  imageContext: any;
  citedIdea: any;
  citedIdeaOpen: any;
  setCitedIdeaOpen: any;
  setCitedIdea: any;
  setBackgroundPoll: any;
  backgroundRevision: any;
  setBackgroundApprovalRevision: any;
  setOpenBackgroundTask: any;
  advancedProbe: any;
  advancedModalOpen: any;
  setAdvancedModalOpen: any;
  globalSearchOpen: any;
  agents: any;
  globalSearchQuery: any;
  globalSearchResultsRef: any;
  globalSearch: any;
  allSessions: any;
  sessions: any;
  setOpenGroup: any;
  groupChats: any;
  refreshGroupChats: any;
  setAgentHeaderPanel: any;
  setSessionBoardViewMode: any;
  setPinnedOnly: any;
  cancelInitialScroll: any;
  searchJumpTokenRef: any;
  pendingSearchJumpKeyRef: any;
  searchJumpRequestTokenRef: any;
  setPendingSearchJump: any;
  ensureSessionRow: any;
  openingSessionRef: any;
  openSession: any;
  sessionOpenIntentRef: any;
  globalSearchSentinelRef: any;
  loadMoreGlobalSearch: any;
  modalTimeline: any;
  modalSteps: any;
  modalTiming: any;
  modalStatus: any;
  activePluginConversation: any;
  setTimelineModal: any;
  lightbox: any;
  setLightbox: any;
  groupMemberConnection: any;
  preferredCreateBackend: any;
  setCreateDialog: any;
  groupChatEnabled: any;
  agentListRef: any;
  updateAgentListFade: any;
  chatList: any;
  activeAgentId: any;
  setAgentMenu: any;
  backendOfKnownAgent: any;
  avatarVersion: any;
  listLive: any;
  activeRealPreview: any;
  previews: any;
  groupCacheScope: any;
  groupPanelCache: any;
  chatBackendCatalog: any;
  currentGroup: any;
  recoveryCard: any;
  showSessionBoard: any;
  sessionBoardViewMode: any;
  toast: any;
  setToast: any;
  activeAgentHeaderPanel: any;
  agentHeaderInstant: any;
  agentAvatarBackRef: any;
  agentProfileButtonLabel: any;
  agentAvatarEditing: any;
  agentAvatarSaving: any;
  backToAgentProfile: any;
  toggleAgentHeaderPanel: any;
  activeHeaderStatus: any;
  activeAgentSessions: any;
  mainSessionKey: any;
  sessionMenuRows: any;
  createChatSession: any;
  sendChatMessage: any;
  activeBackend: any;
  refreshSessions: any;
  agentArtifactsOpen: any;
  routerNavigate: any;
  setImmersive: any;
  agentHeaderPanelMounted: any;
  agentHeaderScope: any;
  activeBackendDescriptor: any;
  onProfileRenamed: any;
  setAgentAvatarSaving: any;
  setAvatarVersion: any;
  pinnedList: any;
  pinNavIndex: any;
  setPinNavIndex: any;
  scrollToMessage: any;
  unpinId: any;
  pinnedOnly: any;
  threadRef: any;
  onThreadScroll: any;
  onThreadHistoryInput: any;
  stoppedScrollKeyRef: any;
  keyedThreadGroups: any;
  standaloneActivityFor: any;
  footerActivityFor: any;
  openTimelineModal: any;
  respondPrompt: any;
  liveTurn: any;
  liveBubble: any;
  runWaitBySession: any;
  groupRefs: any;
  openMenu: any;
  revealAttachmentFile: any;
  activeLegacyHtmlPolicy: any;
  sendCanvasWidgetPrompt: any;
  canPinActiveCanvas: any;
  pinnedSessionBoardWidgets: any;
  sessionBoardMutating: any;
  pinCanvasWidget: any;
  jumpToQuoted: any;
  latestUserMessageKey: any;
  latestAssistantMessageKeys: any;
  latestReplyMessages: any;
  renderGroupContinuation: any;
  renderBackgroundTasks: any;
  sending: any;
  retryErrorGroup: any;
  renderErrorRecovery: any;
  compactContext: any;
  copyText: any;
  quoteGroup: any;
  pinnedIds: any;
  pinGroup: any;
  deleteGroup: any;
  routerLocation: any;
  immersive: any;
  messageNavigation: any;
  historyPager: any;
  locateChatMessage: any;
  activeSessionBoardScope: any;
  sessionBoardForDisplay: any;
  capsEpoch: any;
  sessionBoardLoading: any;
  sessionBoardStale: any;
  setSessionBoardReload: any;
  moveSessionBoardWidget: any;
  removeSessionBoardWidget: any;
  decideSessionBoardGrant: any;
  showJump: any;
  jumpToLatest: any;
  sidebarReadsStarted: any;
  planDock: any;
  supportsActiveAttachments: any;
  onDropFiles: any;
  quote: any;
  setQuote: any;
  removeAttachment: any;
  composerRef: any;
  activeWriterHint: any;
  onPasteImages: any;
  composerChange: any;
  composerKeyDown: any;
  fileInputRef: any;
  attachAccept: any;
  onPickFiles: any;
  modelButtonRef: any;
  usesRuntimeModelPicker: any;
  selectableModels: any;
  runtimeModels: any;
  displayModel: any;
  displayModelProvider: any;
  displayBindingId: any;
  displayModelProviderRef: any;
  selectComposerModel: any;
  modelsLoading: any;
  modelsError: any;
  refreshModelMenu: any;
  nativeModelSelectionDisabled: any;
  recoveryRequiredTokens: any;
  dismissModelRecovery: any;
  effortControl: any;
  effortControlKey: any;
  permissionOptions: any;
  activePermissionMode: any;
  changePermissionMode: any;
  contextIndicator: any;
  abortActive: any;
  serviceRecoveryBusy: any;
  sendController: any;
  submit: any;
  draftExcerpts: any;
  statusNotices: any;
  agentMenu: any;
  creatingBackend: any;
  createDialog: any;
  closeMenu: any;
  activeGroupIdRef: any;
  quotePage: any;
  runningKeys: any;
  forkFromEntry: any;
  immersivePhase: any;
  immersiveLive: any;
  sendSeq: any;
  setHistoryBoundaryKey: any;
  immersiveInputRef: any;
  recoveryNotice: any;
  statusOf: any;
  refreshChat: any;
  renameSessionTo: any;
  deleteActiveSession: any;
  immersiveMessages: any;
  immersiveModelButtonRef: any;
  listening: any;
  toggleTalk: any;
  sttSupported: any;
  activeAgentState: any;
  companion: any;
  panel: any;
  conversation: any;
  fixedKey: any;
  chatBackendScopeKey: any;
  enabledChatBackends: any;
  followUpsConnected: any;
  messages: any;
  agentConnectionState: any;
  viewedSessionKey: any;
  pinnedReport: any;
  pinned: any;
  pinnedKey: any;
  needsReportRefresh: any;
  creatingReportChat: any;
  startReportChat: any;
  report: any;
  taskReport: any;
  inReport: any;
  viewingPinnedChat: any;
  normalComposer: any;
  watchPrompts: any;
  setWatchPrompts: any;
  onAsk: any;
  excerptScope: any;
  backgroundApprovals: any;
  disabledBackends: any;
  degradedBackendsRef: any;
  send: any;
  appToast: any;
}

export function renderChatPageView(params: RenderChatPageViewParams) {
  const {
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
  } = params;

  // slash 命令菜单（command 列表 + arg 子菜单）。同一份节点渲染进普通 composer 和沉浸
  // composer——两处都是 position 容器，.slash-menu 的 absolute bottom:100% 各自就位。
  const slashMenuNode = (
    <>
      {slashOpen && slashMode === "command" && (
        <div
          className="slash-menu ui-floating-surface"
          role="listbox"
          aria-label={t("chat.slashCommands")}
          onMouseDown={(e) => e.preventDefault()} /* keep focus in the textarea on item click */
        >
          {(activeSlashCatalog || activeNativeSlash) && (
            <div className="slash-menu__catalog" role="status">
              <span>{!activeSlashCatalog ? t("chat.slashWaiting")
                : activeSlashCatalog.status === "loading" ? t("chat.slashLoading")
                : activeSlashCatalog.status === "error" ? t("chat.slashLoadFailed", { message: activeSlashCatalog.message })
                : activeSlashCatalog.status === "unsupported" ? activeSlashCatalog.message
                : activeSlashCatalog.message || t("chat.slashCatalogReady", { count: activeSlashCatalog.commands.length })}</span>
              {activeSlashCatalog?.status !== "loading" && (
                <button type="button" onClick={retrySlashCatalog}>{t("chat.slashRefresh")}</button>
              )}
            </div>
          )}
          {slashItems.length === 0 && <div className="slash-menu__label">{t("chat.slashNoMatches")}</div>}
          {slashItems.map((cmd: any, idx: any) => {
            const showLabel = idx === 0 || slashItems[idx - 1].category !== cmd.category
              || (slashItems[idx - 1].source === "Shoggoth") !== (cmd.source === "Shoggoth");
            const isActive = idx === slashIndex;
            return (
              <Fragment key={cmd.name}>
                {showLabel && (
                  <div className="slash-menu__label">
                    {cmd.source === "Shoggoth" ? "Shoggoth · " : ""}{t(`chat.slashCategory.${cmd.category}`, { defaultValue: CATEGORY_LABELS[cmd.category as keyof typeof CATEGORY_LABELS] ?? cmd.category })}
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={isActive ? "slash-menu__item is-active" : "slash-menu__item"}
                  onMouseEnter={() => setSlashIndex(idx)}
                  onClick={() => applySlashCommand(cmd)}
                >
                  <span className="slash-menu__icon">
                    <SlashIcon name={cmd.icon} />
                  </span>
                  <span className="slash-menu__name">/{cmd.name}</span>
                  {cmd.args && <span className="slash-menu__args">{cmd.args}</span>}
                  <span className="slash-menu__desc" title={slashDescriptionDisplayText(cmd.description)}>{translateSlashDescription(cmd.description, t)}</span>
                  {cmd.source && <span className="slash-menu__badge" title={cmd.source}>{cmd.source}</span>}
                  {cmd.execution === "cli" && <span className="slash-menu__badge">{t("chat.slashCliOnly")}</span>}
                  {cmd.argOptions?.length ? (
                    <span className="slash-menu__badge">{t("chat.slashOptionCount", { count: cmd.argOptions.length })}</span>
                  ) : cmd.instant ? (
                    <span className="slash-menu__badge">{t("chat.slashInstant")}</span>
                  ) : null}
                </button>
              </Fragment>
            );
          })}
          <div className="slash-menu__footer">
            <kbd>↑↓</kbd> {t("chat.kbdNavigate")}　<kbd>Tab</kbd> {t("chat.kbdFill")}　<kbd>Enter</kbd> {t("chat.kbdSelect")}　<kbd>Esc</kbd> {t("chat.kbdClose")}
          </div>
        </div>
      )}
      {slashOpen && slashMode === "args" && slashArgItems.length > 0 && (
        <div
          className="slash-menu ui-floating-surface"
          role="listbox"
          aria-label={t("chat.argOptions")}
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="slash-menu__label">
            /{slashArgCmd?.name} — {slashArgCmd && translateSlashDescription(slashArgCmd.description, t)}
          </div>
          {slashArgItems.map((opt: any, idx: any) => {
            const isActive = idx === slashIndex;
            return (
              <button
                key={opt}
                type="button"
                role="option"
                aria-selected={isActive}
                className={isActive ? "slash-menu__item is-active" : "slash-menu__item"}
                onMouseEnter={() => setSlashIndex(idx)}
                onClick={() => applySlashArg(opt, true)}
              >
                <span className="slash-menu__name">{opt}</span>
                <span className="slash-menu__desc">/{slashArgCmd?.name} {opt}</span>
              </button>
            );
          })}
          <div className="slash-menu__footer">
            <kbd>↑↓</kbd> {t("chat.kbdNavigate")}　<kbd>Tab</kbd> {t("chat.kbdFill")}　<kbd>Enter</kbd> {t("chat.kbdRun")}　<kbd>Esc</kbd> {t("chat.kbdClose")}
          </div>
        </div>
      )}
    </>
  );
  const messageMenu = menu && "group" in menu ? menu : null;
  const menuBackgroundTask = messageMenu?.backgroundTask;
  const backgroundModalOpen = activeKey && (newSideChat?.key === activeKey || openBackgroundTask?.key === activeKey);
  const selectionTools = activeKey && !activeGroupId && !backgroundModalOpen ? <ChatSelectionTools key={activeKey} scope={activeKey} items={excerpts}
    backgroundTasks={backgroundTasks?.key === activeKey ? backgroundTasks.tasks : undefined}
    onOpenBackgroundChat={taskId => openTaskDetails(taskId, true)}
    onAsk={onAsk} /> : null;
  const menuForkEntryId = messageMenu
    ? forkEntryIdAt(messageMenu.group.msgs, messageMenu.msgIndex, activeAdvancedMethods)
    : null;
  const closeGlobalSearch = () => {
    globalSearchTokenRef.current += 1;
    globalSearchMoreAbortRef.current?.abort();
    globalSearchMoreAbortRef.current = null;
    setGlobalSearchOpen(false);
    setGlobalSearchQuery("");
    setGlobalSearch({ status: "idle", data: null, loadingMore: false, loadMoreError: false });
  };
  const renderOlderHistoryControl = () => {
    if (!historyLoaded || !activeKey || earlierHistory.key !== activeKey || searchHistoryWindowKeyRef.current === activeKey) return null;
    if (earlierHistory.cursor) {
      if (earlierHistory.error)
        return <button type="button" className="chat-archive-bar is-retry" data-testid="chat-history-earlier-retry" onClick={loadEarlierHistory}>
          {t("chat.historyRetryEarlier")}
        </button>;
      return earlierHistory.loading && !unreadAnchor?.pending ? (
        <div className="chat-archive-bar is-note is-loading" data-testid="chat-history-earlier-loading">
          <FusionLoader size="sm" label={t("chat.historyLoadingEarlier")} />
        </div>
      ) : null;
    }
    const atBoundary = historyBoundaryKey === activeKey;
    if (supportsSessionArchive(chatBackendDescriptors, backendOfSession(activeKey))) {
      if (archive.key !== activeKey) return null;
      if (archive.status === "loading")
        return <div className="chat-archive-bar is-note is-loading" data-testid="chat-history-archive-loading">
          <FusionLoader size="sm" label={t("chat.archiveLoading")} />
        </div>;
      if (archive.status === "error")
        return <button type="button" className="chat-archive-bar is-retry" data-testid="chat-history-archive" onClick={maybeLoadArchive}>
          {t("chat.archiveRetry")}
        </button>;
      if (atBoundary && archive.status === "unsupported" && archive.error === "remote")
        return <div className="chat-archive-bar is-note" role="status">{t("chat.archiveRemote")}</div>;
      if (archive.status !== "empty" && (archive.status !== "loaded" || archive.hasMore)) return null;
    }
    return atBoundary
      ? <div className="chat-archive-bar is-note" data-testid="chat-history-complete" role="status">{t("chat.historyStartReached")}</div>
      : null;
  };
  const historyControl = !historyLoaded && (showInstallNotice || activeAgentState) ? null : !historyLoaded && historyError ? (
    activeRecoveryHint ? <div className="chat-archive-bar is-note">{activeRecoveryHint}</div> : (
      <button
        type="button"
        className="chat-archive-bar is-retry"
        data-testid="chat-history-retry"
        title={t("chat.historyRetry")}
        onClick={() => {
          setHistoryError(null);
          if (activeKeyRef.current) void loadHistory(activeKeyRef.current);
        }}
      >
        {t("chat.historyLoadFailed", { msg: translateGatewayError(historyError, t) })}
      </button>
    )
  ) : !historyLoaded && !historyVisible && activeKey ? (
    <div className="chat-archive-bar is-note is-loading" data-testid="chat-history-loading">
      <FusionLoader size="sm" label={t("chat.historyLoading")} />
    </div>
  ) : renderOlderHistoryControl();

  const queuedMessages = activeQueue.length > 0 && (
    <div className="chat-queue">
      {activeQueue.map((m: any, i: any) => {
        const annotations = parseChatAnnotations(m.text);
        const label = annotations ? [annotations.body, t("excerpt.count", { count: annotations.notes.length })].filter(Boolean).join(" · ") : m.text;
        return (
        <div key={m.id} className="chat-queue__chip">
          <span className="chat-queue__idx">{i + 1}</span>
          <button
            type="button"
            className="chat-queue__text"
            title={t("chat.queueEditHint")}
            onClick={() => reclaimQueued(m.id)}
          >
            {label.length > 200 ? `${label.slice(0, 200)}…` : label || "📎"}
            {m.atts.length > 0 && <span className="chat-queue__att">📎{m.atts.length}</span>}
          </button>
          {activeKey && canSteerQueued(activeKey, m) && (
            <button type="button" className="chat-queue__steer" onClick={() => steerQueued(activeKey, m)}>{t("chat.queueSteer")}</button>
          )}
          <button type="button" className="chat-queue__x" title={t("common.remove")} aria-label={t("common.remove")} onClick={() => removeQueued(m.id)}>
            <IconRemoveAttachment />
          </button>
        </div>
      ); })}
      {activeKey && !queueSendable(activeKey) && (
        <span className="chat-queue__pending">{t("chat.queuePendingReconnect")}</span>
      )}
      {activeQueue.length >= 2 && (
        <button type="button" className="chat-queue__clear" onClick={clearQueue}>
          {t("chat.queueClearAll")}
        </button>
      )}
    </div>
  );
  const getTurnPlaceholder = () => {
    if (!activeKey || !activeRunInFlight || !activeSendReady || activeRecoveryRequired || activePendingStop
      || verificationKeys.has(activeKey) || !connected || input.trimStart().startsWith("/")) return null;
    if (promptAttentionByKey[activeKey]) return t("chat.composerWaitingCard");
    if (attachments.length || quotedAttachmentsForSession(activeKey, capabilitiesForSession(activeKey)).length)
      return t("chat.composerQueueAttachment");
    if (canSteerSession(activeKey, 0)) return t("chat.composerSteer");
    if (runStatusBySessionRef.current.get(activeKey) === "running" && steeringCapabilitiesForSession(activeKey)?.steer === false)
      return t("chat.composerQueueRuntime");
    return t("chat.composerQueue");
  };
  const turnPlaceholder = getTurnPlaceholder();

  const renderThread = (items: typeof keyedThreadGroups) => (
    <ChatThreadView
      keyedThreadGroups={items} t={t} standaloneActivityFor={standaloneActivityFor}
      footerActivityFor={footerActivityFor} openTimelineModal={openTimelineModal} respondPrompt={respondPrompt}
      liveTurn={liveTurn} liveBubble={liveBubble} runWait={activeRunInFlight && activeKey ? runWaitBySession[activeKey] : undefined}
      agentName={active ? sessionName(active) : undefined} groupRefs={groupRefs} openMenu={openMenu}
      setLightbox={setLightbox} revealAttachmentFile={revealAttachmentFile}
      activeBackend={activeBackend} activeKey={activeKey} excerptScope={excerptScope}
      activeLegacyHtmlPolicy={activeLegacyHtmlPolicy}
      sendCanvasWidgetPrompt={sendCanvasWidgetPrompt} canPinActiveCanvas={canPinActiveCanvas}
      pinnedSessionBoardWidgets={pinnedSessionBoardWidgets} sessionBoardMutating={sessionBoardMutating} pinCanvasWidget={pinCanvasWidget}
      jumpToQuoted={jumpToQuoted} latestUserMessageKey={latestUserMessageKey}
      latestAssistantMessageKeys={latestAssistantMessageKeys} latestReplyMessages={latestReplyMessages} imageContext={imageContext}
      renderGroupContinuation={renderGroupContinuation} renderBackgroundTasks={renderBackgroundTasks} openTaskDetails={openTaskDetails}
      sending={sending} retryErrorGroup={retryErrorGroup} renderErrorRecovery={renderErrorRecovery} compactContext={compactContext} copyText={copyText} quoteGroup={quoteGroup}
      pinnedIds={pinnedIds} pinGroup={pinGroup} deleteGroup={deleteGroup}
    />
  );
  const approvalTarget = activePluginConversation && <McpApprovalTarget conversation={activePluginConversation}
    agentName={active ? sessionName(active) : undefined}
    enabled={(!!fixedKey || viewingPinnedChat || routerLocation.pathname === "/chat") && !activeGroupId && normalComposer && historyVisible
      && (!showSessionBoard || sessionBoardViewMode === "chat")} />;
  const sessionPrompts = connected && !activeGroupId && activeKey ? watchPrompts.filter((entry: any) => entry.sessionKey === activeKey) : [];
  const watchRequests = sessionPrompts.length > 0 && <div data-watch-interaction="" className="chat-watch-request">
    {sessionPrompts.map((entry: any) => (
      <ChatPromptCard key={entry.id} entry={entry} agentName={active ? sessionName(active) : undefined} compactApproval compactInput
        onRespond={async (_, data) => {
          if (activeKeyRef.current !== entry.sessionKey || document.hidden) throw new Error(t("chat.requestFailed"));
          try {
            const result = await send("chat.respond", { sessionKey: entry.sessionKey, requestId: entry.requestId, ...data });
            if (result?.payload?.run?.id !== entry.runId || result.payload.requestId !== entry.requestId
              || result.payload.state !== "responded") throw new Error(t("chat.requestFailed"));
            acknowledgeDashboardPrompt({ backendId: activeBackend, runId: entry.runId, requestId: entry.requestId });
            setWatchPrompts((entries: any[]) => entries.filter((item: any) => item.id !== entry.id));
          } catch (error) {
            appToast.error(t("chat.promptRespondFailed", { msg: t("chat.requestFailed") }));
            throw error;
          }
        }} />
    ))}
  </div>;
  const conversationDock = <>
    {normalComposer && watchRequests}
    {normalComposer && activeKey && (sidebarReadsStarted || historyVisible || historyLoaded) && (
      <Suspense fallback={null}>
        <ChatConnectionRequests key={`mcp-requests:${activeKey}`} backendId={activeBackend} agentId={agentOf(activeKey)} sessionKey={activeKey} visible={normalComposer && !activeGroupId && (!!fixedKey || viewingPinnedChat || routerLocation.pathname === "/chat")} />
      </Suspense>
    )}
    {normalComposer && planDock}
  </>;
  const quoteBar = quote && <ChatComposerQuote text={quote.text} onRemove={() => setQuote(null)}>
    <QuoteImages media={quote.media} />
  </ChatComposerQuote>;
  const log = companion && conversation && companionLog(keyedThreadGroups, conversation.turns, renderThread, companion.state.locale === "zh-CN");
  const submitPanel = async () => {
    if (!companion || !input.trim() || panel?.question || activeRunInFlight || activePendingStop) return;
    // Explicit attachment/page quotes use the regular attachment transport.
    if (quote?.media?.length || attachments.length || draftExcerpts.length) return submit();
    const text = quote && quote.key === fixedKey ? prependChatQuote(input, quote.text) : input;
    if (await companion.send(text)) setQuote(null);
  };

  const messageActions = <>
    {menu && "selectedText" in menu && <ChatMessageContextMenu x={menu.x} y={menu.y} onClose={closeMenu}
      onCopy={() => copyText(menu.selectedText)} />}
    {messageMenu && <ChatMessageContextMenu x={messageMenu.x} y={messageMenu.y} onClose={closeMenu}
      onCopy={messageMenu.copyText || messageMenu.media.length ? () => copyText(messageMenu.copyText, messageMenu.media) : undefined}
      onCopyContinuation={messageMenu.continuation && messageMenu.continuation.sessionKey === activeKey && !activeGroupId ? () => {
        const source = messageMenu.continuation;
        if (source && source.sessionKey === activeKeyRef.current && !activeGroupIdRef.current) copyText(JSON.stringify(source.reference));
      } : undefined}
      onQuote={messageMenu.pageTarget ? () => quotePage(messageMenu.pageTarget!)
        : messageMenu.media.length || groupSnippet(messageMenu.group) ? () => quoteGroup(messageMenu.group, messageMenu.msgIndex, messageMenu.partIndex, messageMenu.attachmentTarget) : undefined}
      onOpenTaskDetails={menuBackgroundTask && menuBackgroundTask.key === activeKey
        ? () => openTaskDetails(menuBackgroundTask.taskId) : undefined}
      onPin={messageMenu.group.msgs.some((message: any) => message.actionId) ? () => pinGroup(messageMenu.group) : undefined}
      pinned={messageMenu.group.msgs.some((message: any) => message.actionId && pinnedIds.has(message.actionId))}
      onDelete={messageMenu.group.msgs.some((message: any) => message.actionId) ? () => deleteGroup(messageMenu.group) : undefined}
      extra={SHOW_SESSION_FORK && menuForkEntryId && activeKey ? <button type="button" role="menuitem"
        className="chat-ctxmenu__item" disabled={runningKeys.has(activeKey)}
        onClick={() => { closeMenu(); void forkFromEntry(activeKey, menuForkEntryId); }}>
        <IconFork /><span>{t("chat.advanced.forkHere")}</span>
      </button> : undefined} />}
  </>;
  const chatAgent = activeKey ? {
    id: agentOf(activeKey), name: active ? sessionName(active) : chatAgentDisplayName(agentOf(activeKey)), avatarVersion,
  } : null;
  const showTaskReply = taskReport.current ? () => taskReport.setExpanded(true)
    : inReport ? () => report.setExpanded(true) : undefined;
  const backgroundPanel = backgroundModalOpen && !activeGroupId ? (
    <ChatReportOpenContext.Provider value={taskReport.openReport}>
    {newSideChat && newSideChat.key === activeKey ? <Suspense fallback={null}><BackgroundTaskModal inline={inReport} onSend={showTaskReply} key={`new:${activeKey}`}
      sessionKey={newSideChat.key} taskId="" opening={newSideChat} initialFocus revision={0} Conversation={BackgroundTaskConversation}
      agentName={chatAgent?.name}
      onStarted={task => {
        setNewSideChat(null); setBackgroundPoll((value: any) => value + 1);
        openTaskDetails(task.taskId, true);
      }} onClose={() => setNewSideChat(null)} /></Suspense> : openBackgroundTask && openBackgroundTask.key === activeKey ? (
      <Suspense fallback={null}>
        <BackgroundTaskModal key={openBackgroundTask.taskId} sessionKey={openBackgroundTask.key} taskId={openBackgroundTask.taskId} sideChat={openBackgroundTask.sideChat}
          agentName={chatAgent?.name} revision={backgroundRevision} Conversation={BackgroundTaskConversation}
          inline={inReport || !!taskReport.current} onSend={showTaskReply}
          renderInline={taskReport.current ? content => (
            <ReportChatSurface report={taskReport} agent={chatAgent}
              contextLabel={t(openBackgroundTask.sideChat ? "excerpt.background" : "backgroundTask.detailTitle")}>
              {content}
            </ReportChatSurface>
          ) : undefined}
          onChanged={() => {
            setBackgroundPoll((value: any) => value + 1);
            setBackgroundApprovalRevision((value: any) => value + 1);
          }} onClose={() => setOpenBackgroundTask(null)} />
      </Suspense>
    ) : null}
    </ChatReportOpenContext.Provider>
  ) : null;

  return (
    <ChatReportOpenContext.Provider value={report.openReport}>
    <ChatInspirationOpenContext.Provider value={openCitedIdea}>
    <ChatCronProvider backendScope={chatBackendScopeKey} enabled={connected && (!!fixedKey || viewingPinnedChat || (sidebarReadsStarted
      && (routerLocation.pathname === "/chat" || routerLocation.pathname === "/")))
      && enabledChatBackends.some((id: string) => chatBackendDescriptors.get(id)?.surfaces.dashboardRuns)}>
    <FollowUpChatProvider sessionKey={activeKey} backendId={activeBackend} agentId={activeAgentId}
      connected={followUpsConnected} messages={messages} immersive={immersive}>
    <ChatMediaContext.Provider value={imageContext}>
    {citedIdea && <Suspense fallback={null}>
      <ChatInspirationDetail key={citedIdea.id} id={citedIdea.id} citedRevision={citedIdea.revision} open={citedIdeaOpen}
        onClose={() => setCitedIdeaOpen(false)} onOpenChangeComplete={open => { if (!open) setCitedIdea(null); }} />
    </Suspense>}
    {!inReport && backgroundPanel}
    {advancedProbe && advancedProbe.key === activeKey && advancedModalOpen ? (
      <Suspense fallback={null}>
        <SessionAdvancedModal
          key={`${advancedProbe.backendId}:${advancedProbe.key}`}
          open={advancedModalOpen}
          backendId={advancedProbe.backendId}
          agentId={advancedProbe.agentId}
          sessionKey={advancedProbe.key}
          initialDescription={advancedProbe.description}
          onClose={() => setAdvancedModalOpen(false)}
        />
      </Suspense>
    ) : null}
    <Modal
      open={globalSearchOpen}
      title={t("chat.globalSearchTitle")}
      subtitle={t("chat.globalSearchSubtitle", { count: agents.length })}
      onClose={closeGlobalSearch}
      width={760}
    >
      <div className="chat-global-search">
        <label className="chat-global-search__field">
          <span aria-hidden><IconSearch /></span>
          <input
            autoFocus
            maxLength={4096}
            value={globalSearchQuery}
            onChange={(event) => setGlobalSearchQuery(event.target.value)}
            placeholder={t("chat.globalSearchPlaceholder")}
            aria-label={t("chat.globalSearchTitle")}
          />
        </label>
        <div ref={globalSearchResultsRef} className="chat-global-search__results" aria-live="polite">
          {globalSearch.status === "loading" && (
            <div className="chat-global-search__note">{t("chat.globalSearchSearching")}</div>
          )}
          {globalSearch.status === "error" && (
            <div className="chat-global-search__note is-error">{t("chat.globalSearchFailed")}</div>
          )}
          {globalSearch.status === "done" && globalSearch.data && (() => {
            const data = { ...globalSearch.data, results: globalSearch.data.results.filter((hit: any) =>
              "kind" in hit || isVisibleSession(allSessions.find((row: any) => row.key === hit.key) || { key: hit.key })) };
            const unavailable = data.unsupportedAgents + data.failedAgents;
            return (
              <>
                {unavailable > 0 && (
                  <div className="chat-global-search__note">
                    {t("chat.globalSearchPartial", { count: unavailable })}
                  </div>
                )}
                {data.groupSearch === "partial" && (
                  <div className="chat-global-search__note">{t("chat.globalSearchGroupPartial")}</div>
                )}
                {data.groupSearch === "unavailable" && (
                  <div className="chat-global-search__note">{t("chat.globalSearchGroupUnavailable")}</div>
                )}
                {data.results.length === 0 && (
                  <div className="chat-global-search__note">
                    {data.searchedAgents === 0 && (!data.groupSearch || data.groupSearch === "unavailable")
                      ? t("chat.globalSearchUnavailable")
                      : t("chat.globalSearchEmpty")}
                  </div>
                )}
                {data.results.map((hit: any) => {
                  const isGroup = "kind" in hit;
                  const row = isGroup ? undefined : sessions.find((session: any) => session.key === hit.key);
                  const label = isGroup
                    ? hit.authorName || t(hit.message.author.kind === "user" ? "groupChat.you" : "groupChat.someMember")
                    : row ? friendlySessionLabel(row, t) : hit.key.split(":").slice(2).join(":") || hit.key;
                  return (
                    <button
                      key={globalSearchHitIdentity(hit)}
                      type="button"
                      className="chat-global-search__item"
                      title={isGroup ? hit.groupName : hit.key}
                      onClick={() => {
                        if (isGroup) {
                          setOpenGroup({ groupId: hit.message.groupId, activeKey,
                            searchTarget: { ownerScope: hit.ownerScope, message: hit.message } });
                          closeGlobalSearch();
                          if (!groupChats.some((group: any) => group.group.id === hit.message.groupId)) void refreshGroupChats();
                          return;
                        }
                        setOpenGroup(null);
                        setAgentHeaderPanel(null);
                        setSessionBoardViewMode("chat");
                        setPinnedOnly(false);
                        cancelInitialScroll();
                        const token = ++searchJumpTokenRef.current;
                        pendingSearchJumpKeyRef.current = hit.key;
                        searchJumpRequestTokenRef.current = null;
                        setPendingSearchJump({ ...hit, query: data.query, token });
                        ensureSessionRow(hit.key, hit.ts, {
                          backendId: hit.backendId,
                          agentId: hit.agentId,
                          agentName: hit.agentName,
                        });
                        // Reopening the active session replaces the messages and lands at its tail.
                        if (activeKeyRef.current !== hit.key || openingSessionRef.current || historyError) void openSession(hit.key);
                        else sessionOpenIntentRef.current += 1;
                        closeGlobalSearch();
                      }}
                    >
                      <span className="chat-global-search__identity">
                        <span className="chat-global-search__agent">{isGroup ? hit.groupName : hit.agentName}</span>
                        <span className="chat-global-search__session">{label}</span>
                      </span>
                      <span className="chat-global-search__snippet">{hit.snippet}</span>
                      {hit.ts ? <span className="chat-global-search__time">{absTime(hit.ts)}</span> : null}
                    </button>
                  );
                })}
                {data.hasMore && (
                  <div ref={globalSearchSentinelRef} className="chat-global-search__sentinel">
                    {globalSearch.loadingMore && t("chat.globalSearchLoadingMore")}
                    {globalSearch.loadMoreError && (
                      <>
                        <span>{t("chat.globalSearchLoadMoreFailed")}</span>
                        <button type="button" onClick={() => void loadMoreGlobalSearch()}>
                          {t("chat.globalSearchRetry")}
                        </button>
                      </>
                    )}
                  </div>
                )}
                {!data.hasMore && data.truncated && data.results.length > 0 && (
                  <div className="chat-global-search__note">{t("chat.globalSearchSourceLimited")}</div>
                )}
              </>
            );
          })()}
        </div>
      </div>
    </Modal>
    <ChatProcessDialog open={!!modalTimeline} steps={modalSteps} timing={modalTiming} status={modalStatus}
      notice={modalTimeline?.noticeState ? <p role="status">{t(`turnLab.proactiveActivity.${modalTimeline.noticeState}`)}</p> : undefined}
      pluginConversation={activePluginConversation} onClose={() => setTimelineModal(null)} />
    {lightbox && <Suspense fallback={null}><ChatMediaLightbox media={lightbox} onClose={() => setLightbox(null)} /></Suspense>}
    <GroupMemberConnectionContext.Provider value={groupMemberConnection}>
    {companion ? <>
      <Suspense fallback={null}><CompanionApprovalInbox /></Suspense>
      <div className={companion.logClass} role="log" data-chat-media-viewport data-native-ui-surface
        ref={threadRef} onWheel={onThreadHistoryInput} onKeyDown={onThreadHistoryInput}
        onScroll={({ currentTarget }) => {
          currentTarget.toggleAttribute("data-scrolled", currentTarget.scrollTop > 0);
          onThreadScroll();
        }}>
        {toast && <ChatToast notice={toast} onDismiss={() => setToast(null)} />}
        {historyControl}
        {log?.earlier}
        <div className={companion.latestClass} data-companion-turn>
          {log?.latest}
          {approvalTarget}
          {conversationDock}
          {queuedMessages}
          {quoteBar}
          {statusNotices}
        </div>
      </div>
      {companion.renderComposer({ submit: () => void submitPanel(), running: activeRunInFlight, stop: () => void abortActive(),
        stopping: !!activePendingStop, waiting: !!activeKey && !!promptAttentionByKey[activeKey] })}
    </> : <div className="chat-shell">
      <aside className="chat-aside">
        <div className="chat-aside__head">
          <div className="chat-aside__title-row">
            <div className="chat-aside__title">{t("chat.title")}</div>
            <div className="chat-aside__actions">
              <button
                type="button"
                className="chat-aside__action chat-aside__search"
                title={t("chat.globalSearchTitle")}
                aria-label={t("chat.globalSearchTitle")}
                aria-haspopup="dialog"
                onClick={() => setGlobalSearchOpen(true)}
              >
                <IconSearch />
              </button>
              <Menu.Root modal={false}>
                <Menu.Trigger className="chat-aside__action" data-icon-button="" title={t("common.create")} aria-label={t("common.create")}>
                  <IconPlus />
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Positioner className="chat-aside__menu-positioner" align="end" sideOffset={6} collisionPadding={8}>
                    <Menu.Popup className="chat-ctxmenu chat-ctxmenu--create ui-floating-surface">
                      <Menu.Item className="chat-ctxmenu__item" disabled={!preferredCreateBackend}
                        title={preferredCreateBackend ? undefined : t("agents.createUnavailable")}
                        onClick={() => { if (preferredCreateBackend) setCreateDialog({ kind: "agent", backendId: preferredCreateBackend.id }); }}>
                        {t("chat.newAssistant")}
                      </Menu.Item>
                      {groupChatEnabled && <Menu.Item className="chat-ctxmenu__item" onClick={() => setCreateDialog({ kind: "group" })}>
                        {t("groupChat.createTitle")}
                      </Menu.Item>}
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
            </div>
          </div>
          <div className="chat-aside__count">
            {agents.length > 0 ? t("chat.agentCount", { count: agents.length }) : connected ? t("chat.agentCount", { count: 0 }) : t("chat.connecting")}
          </div>
        </div>
        <div ref={agentListRef} className="chat-aside__list" onScroll={updateAgentListFade}>
          {chatList.map((item: any) => {
            if (item.kind === "group") {
              const gc = item.group;
              let backgroundApproval: { sessionKey: string; taskId: string } | undefined;
              if (backgroundApprovals.size) for (const member of gc.members) {
                if (member.state !== "active") continue;
                const sessionKey = `agent:${member.agentId}:group:${gc.ownerScope}:${gc.group.id}:${member.id}`;
                const taskId = backgroundApprovals.get(sessionKey);
                if (taskId) { backgroundApproval = { sessionKey, taskId }; break; }
              }
              return (
                <button
                  key={item.key}
                  className={activeGroupId === gc.group.id ? "chat-agent is-active" : "chat-agent"}
                  onClick={() => setOpenGroup({ groupId: gc.group.id, activeKey, backgroundApproval })}
                  title={gc.group.name}
                >
                  <GroupChatAvatar view={gc} className="chat-agent__avatar" />
                  <span className="chat-agent__body">
                    <span className="chat-agent__top">
                      <span className="chat-agent__name">{gc.group.name}</span>
                      <span className="chat-agent__time">{relTime(item.time, t("chat.justNow"))}</span>
                    </span>
                    <span className="chat-agent__sub">
                      {backgroundApproval ? (
                        <span className="chat-agent__subtext is-attention">{t("backgroundTask.sidebarApproval")}</span>
                      ) : groupChatActivity(gc) === "running" ? (
                        <ChatTypingText className="chat-agent__subtext" text={t("chat.liveStatus.running")} />
                      ) : (
                        <span className="chat-agent__subtext">{groupChatPreview(gc, t)}</span>
                      )}
                    </span>
                  </span>
                </button>
              );
            }
            const g = item.agent;
            const rep = g.sessions[0];
            const name = rep.agentName || chatAgentDisplayName(g.agentId);
            const isActive = !activeGroupId && g.agentId === activeAgentId;
            // 有实时状态时显示其对应会话。空闲时当前助理预览正在阅读的会话。
            // 点击统一使用 g.targetKey，列表位置独立按真实消息时间排序。
            const agentState = agentConnectionState(backendOfSession(rep.key), g.agentId);
            const previewKey = g.previewKey || rep.key;
            const rowTime = g.rowTime;
            return (
              <button
                key={item.key}
                className={!activeGroupId && isActive ? "chat-agent is-active" : "chat-agent"}
                onClick={() => {
                  setOpenGroup(null);
                  const key = g.targetKey || rep.key;
                  setOpenBackgroundTask(g.backgroundTaskId ? { key, taskId: g.backgroundTaskId } : null);
                  void openSession(key);
                }}
                onContextMenu={(e) => {
                  // 右键菜单目前只有「创建群组」；群功能关闭时不弹。
                  if (!groupChatEnabled) return;
                  e.preventDefault();
                  setAgentMenu({ x: e.clientX, y: e.clientY,
                    agent: { backendId: backendOfKnownAgent(g.agentId), agentId: g.agentId, name } });
                }}
                title={g.agentId}
                data-agent-state={agentState}
              >
                <AgentAvatarView agentId={g.agentId} name={name} className="chat-agent__avatar" version={avatarVersion} />
                <span className="chat-agent__body">
                  <span className="chat-agent__top">
                    <span className="chat-agent__name">{name}</span>
                    {g.unread ? (
                      <span className="chat-agent__unread-dot" role="img" aria-label={t("chat.unread")} title={t("chat.unread")} />
                    ) : (
                      <span className={listLive ? "chat-agent__time" : "chat-agent__time is-stale"}>{relTime(rowTime, t("chat.justNow"))}</span>
                    )}
                  </span>
                  <span className="chat-agent__sub">
                    {agentState ? (
                      <span className="chat-agent__subtext">{t(`chat.liveStatus.${agentState}`)}</span>
                    ) : g.attention ? (
                      <>
                        <span className="chat-agent__attention-dot" aria-hidden="true" />
                        <span className="chat-agent__subtext is-attention">{t(g.backgroundTaskId
                          ? "backgroundTask.sidebarApproval" : `chat.liveStatus.${g.attention}`)}</span>
                      </>
                    ) : g.runningKey ? (
                      <ChatTypingText className="chat-agent__subtext" text={t("chat.liveStatus.running")} />
                    ) : (
                      <ChatCronStatus placement="sidebar" backendId={backendOfSession(rep.key)} agentId={g.agentId}>
                        <span className="chat-agent__subtext">
                          {(isActive ? activeRealPreview.text || previews[previewKey] : previews[previewKey]) || (g.sessions.length > 1 ? t("chat.sessionCount", { count: g.sessions.length }) : rep.model || sessionSub(rep))}
                        </span>
                      </ChatCronStatus>
                    )}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      {activeGroupId && (
        <section className="chat-conv">
          <Suspense fallback={<div className="page page-loading"><FusionLoader ariaLabel={t("common.loading")} /></div>}>
            <GroupChatPanel key={`${groupCacheScope}:${activeGroupId}`} groupId={activeGroupId} cache={groupPanelCache} cacheScope={groupCacheScope}
              backgroundChat={{ Conversation: BackgroundTaskConversation, Card: BackgroundTaskCard, Modal: BackgroundTaskModal,
                approval: currentGroup?.backgroundApproval }}
              backends={chatBackendCatalog}
              onArchived={() => { setOpenGroup(null); void refreshGroupChats(); }}
              searchTarget={currentGroup?.searchTarget}
              onSearchTargetHandled={() => setOpenGroup((previous: any) =>
                previous === currentGroup && previous?.searchTarget?.message
                  ? { ...previous, searchTarget: { ownerScope: previous.searchTarget.ownerScope } }
                  : previous)}
              agents={agents.map((g: any) => ({ backendId: backendOfKnownAgent(g.agentId), agentId: g.agentId,
                name: g.sessions[0].agentName || chatAgentDisplayName(g.agentId) }))} />
          </Suspense>
          {recoveryCard && <div className="chat-status-notices">{recoveryCard}</div>}
        </section>
      )}
      {pinnedReport && !needsReportRefresh && !pinnedKey && listLive && connected
        && !disabledBackends.has(pinnedReport.backendId) && !degradedBackendsRef.current.has(pinnedReport.backendId)
        && createPortal(<button className="chat-report chat-report--start" type="button" disabled={creatingReportChat}
          onClick={startReportChat}>{t(creatingReportChat ? "chat.creatingSession" : "chat.pageArtifact.newChat")}</button>, pinnedReport.slot)}
      <ReportChatSurface report={report} pinned={pinned} agent={chatAgent} onAsk={onAsk}
        backgroundTasks={backgroundTasks?.key === activeKey ? backgroundTasks.tasks : undefined}
        onOpenBackgroundChat={taskId => openTaskDetails(taskId, true)}
        background={backgroundPanel} onBack={() => { setNewSideChat(null); setOpenBackgroundTask(null); }}>
      <section className={`chat-conv is-board-${!inReport && showSessionBoard ? sessionBoardViewMode : "chat"}`} data-native-ui-surface
        style={activeGroupId ? { display: "none" } : undefined}>
        {toast && <ChatToast notice={toast} onDismiss={() => setToast(null)} />}
        {!active ? (
          <div className="chat-empty">{t("chat.emptySelect")}</div>
        ) : (
          <>
            {/* top dock: header + search + pinbar float above the full-height thread */}
            <div className="chat-topdock" data-native-ui-clip-edge="top">
            <header className="chat-header" data-agent-panel={activeAgentHeaderPanel ?? undefined}
              data-panel-motion={agentHeaderInstant ? "instant" : undefined}>
              <div className="chat-header__row">
              <button type="button" className="chat-header__avatar-trigger" ref={agentAvatarBackRef}
                title={agentProfileButtonLabel} aria-label={agentProfileButtonLabel}
                aria-expanded={agentAvatarEditing ? undefined : activeAgentHeaderPanel === "profile"} aria-controls="chat-agent-panel"
                disabled={agentAvatarEditing && agentAvatarSaving}
                onClick={event => {
                  if (agentAvatarEditing) backToAgentProfile();
                  else toggleAgentHeaderPanel("profile", event.currentTarget, event.detail === 0);
                }}>
                {agentAvatarEditing ? <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 5-7 7 7 7M5 12h14" /></svg>
                  : activeAgentHeaderPanel === "profile" ? <img src={headerPanelCloseIcon} alt="" />
                    : <AgentAvatarView agentId={agentOf(active.key)} name={sessionName(active)} className="chat-header__avatar" version={avatarVersion} />}
              </button>
              <div className="chat-header__id">
                {agentAvatarEditing ? <h2 id="chat-avatar-picker-title" className="chat-header__page-title">{t("chat.changeAvatar")}</h2> : <>
                <button type="button" className="chat-header__name"
                  title={t("chat.agentPanelProfile")} aria-expanded={activeAgentHeaderPanel === "profile"}
                  aria-controls="chat-agent-panel"
                  onClick={event => toggleAgentHeaderPanel("profile", event.currentTarget, event.detail === 0)}>{sessionName(active)}</button>
                <div className="chat-header__statusline">
                {(activeHeaderStatus === "connecting" || activeHeaderStatus === "reconnecting" || activeHeaderStatus === "offline") && (
                  <span className={`chat-status chat-status--${activeHeaderStatus}`}>
                    <span className="status-dot" />
                    <span className="chat-status__label">{t(activeRecoveryRequired ? "settings.serviceRecoveryRequired" : `chat.liveStatus.${activeHeaderStatus}`)}</span>
                  </span>
                )}
                {activeAgentSessions.length > 1 || mainSessionKey ? (
                  <ChatSessionMenu
                    sessions={sessionMenuRows}
                    activeKey={activeKey || ""}
                    mainSessionKey={mainSessionKey}
                    onSelect={openSession}
                    onCreate={() => { void createChatSession(active.key); }}
                  />
                ) : (
                  <div className="chat-header__meta" title={sessionSub(active)}>{friendlySessionLabel(active, t)}</div>
                )}
                {normalComposer && viewedSessionKey && (activeHeaderStatus === "online" || activeHeaderStatus === "running") && (
                  <ChatCronStatus key={active.key} placement="header" backendId={activeBackend}
                    agentId={agentOf(active.key)} agentName={sessionName(active)} />
                )}
                </div>
                {SHOW_CHAT_CONTEXT_USAGE && active.contextCapabilities && <ChatContextUsage usage={active.contextUsage ?? null}
                  capabilities={active.contextCapabilities} product={active.productContext} busy={!connected || activeRunInFlight}
                  onCompact={async () => {
                    if (active.productContext?.automatic !== "enabled" || !activeAgentId || !activeKey) { void sendChatMessage("/compact", [], true); return; }
                    try {
                      const result = await compactConversation(activeBackend, activeAgentId, activeKey, `summary-${crypto.randomUUID()}`);
                      setToast({ kind: result.status === "unchanged" ? "success" : "pending", text: t(result.status === "unchanged" ? "chat.productContextUnchanged" : "chat.productContextPending") });
                      await refreshSessions();
                    } catch (error) { setToast({ kind: "error", text: error instanceof Error ? error.message : String(error) }); }
                  }} />}
                </>}
              </div>
              {/* tool actions (Figma layout; wired to real features) */}
              <div className="chat-header__tools">
                <button
                  type="button"
                  className={agentArtifactsOpen ? "chat-headbtn is-active chat-artifacts-trigger" : "chat-headbtn chat-artifacts-trigger"}
                  title={t(agentArtifactsOpen ? "common.close" : "chat.agentArtifactsTitle")}
                  aria-label={t(agentArtifactsOpen ? "common.close" : "chat.agentArtifactsTitle")}
                  aria-expanded={agentArtifactsOpen}
                  aria-controls="chat-agent-panel"
                  onClick={event => toggleAgentHeaderPanel("artifacts", event.currentTarget, event.detail === 0)}
                >
                  <img src={agentArtifactsOpen ? headerPanelCloseIcon : headerFilesIcon} alt="" />
                </button>
                <button type="button" className={`chat-headbtn${activeAgentHeaderPanel === "cron" ? " is-active" : ""}`}
                  title={t(activeAgentHeaderPanel === "cron" ? "common.close" : "chat.agentPanelCron")}
                  aria-label={t(activeAgentHeaderPanel === "cron" ? "common.close" : "chat.agentPanelCron")}
                  aria-expanded={activeAgentHeaderPanel === "cron"} aria-controls="chat-agent-panel"
                  onClick={event => toggleAgentHeaderPanel("cron", event.currentTarget, event.detail === 0)}>
                  {activeAgentHeaderPanel === "cron" ? <img src={headerPanelCloseIcon} alt="" /> : <img src={headerCronIcon} alt="" />}</button>
                <button type="button" className={`chat-headbtn${activeAgentHeaderPanel === "inspiration" ? " is-active" : ""}`}
                  title={t(activeAgentHeaderPanel === "inspiration" ? "common.close" : "agents.tabInspiration")}
                  aria-label={t(activeAgentHeaderPanel === "inspiration" ? "common.close" : "agents.tabInspiration")}
                  aria-expanded={activeAgentHeaderPanel === "inspiration"} aria-controls="chat-agent-panel"
                  onClick={event => toggleAgentHeaderPanel("inspiration", event.currentTarget, event.detail === 0)}>
                  {activeAgentHeaderPanel === "inspiration" ? <img src={headerPanelCloseIcon} alt="" /> : <img src={headerNoteIcon} alt="" />}</button>
                <button type="button" className="chat-headbtn" data-chat-agent-details
                  title={t("chat.agentOpenDetails")} aria-label={t("chat.agentOpenDetails")}
                  onClick={() => {
                    setAgentHeaderPanel(null);
                    routerNavigate(`/agents?${new URLSearchParams({ backend: activeBackend, agent: agentOf(active.key) })}`);
                  }}><img src={headerAgentIcon} alt="" /></button>
                {/* Keep the saved immersive view compatible; its header entry is hidden. */}
                <button hidden type="button" className="chat-headbtn" data-testid="chat-immersive-enter"
                  title={t("chat.immersiveEnter")} onClick={() => setImmersive(true)}><IconImmersive /></button>
              </div>
              </div>
              {(activeAgentHeaderPanel || agentHeaderPanelMounted) && (
                <Suspense fallback={null}>
                  <ChatAgentPanel key={agentHeaderScope} kind={activeAgentHeaderPanel} backendId={activeBackend}
                    followUpsConnected={followUpsConnected}
                    onClose={() => setAgentHeaderPanel(null)}
                    backendName={activeBackendDescriptor?.name ?? activeBackend} agentId={agentOf(active.key)} name={sessionName(active)}
                    onRenamed={activeBackendDescriptor?.agentLifecycle?.update ? onProfileRenamed : undefined}
                    avatarVersion={avatarVersion} onEditAvatar={() => setAgentHeaderPanel({ scope: agentHeaderScope, kind: "avatar" })}
                    onAvatarSavingChange={setAgentAvatarSaving} onAvatarSaved={returnToProfile => {
                      setAvatarVersion((v: any) => v + 1);
                      if (returnToProfile) backToAgentProfile();
                    }}>
                    {agentArtifactsOpen && activeAgentId && <ChatAgentArtifacts backend={activeBackend} agentId={activeAgentId}
                      running={activeRunInFlight} setToast={setToast} />}
                  </ChatAgentPanel>
                </Suspense>
              )}
            </header>

            <ChatPinnedMessages items={pinnedList} index={pinNavIndex} onIndex={setPinNavIndex}
              onJump={scrollToMessage} onUnpin={unpinId} pinnedOnly={pinnedOnly} onToggle={() => setPinnedOnly((value: any) => !value)} />
            </div>

            <div className="chat-thread" ref={threadRef} data-history-loaded={historyLoaded} data-chat-media-viewport
              tabIndex={0} role="region" aria-label={t("chat.historyLabel")}
              {...(activeAgentHeaderPanel ? { inert: "", "aria-hidden": true } : {})}
              onScroll={onThreadScroll} onWheel={onThreadHistoryInput} onKeyDown={onThreadHistoryInput}
              onPointerDownCapture={() => {
                cancelInitialScroll();
                stoppedScrollKeyRef.current = null;
              }}
              onKeyDownCapture={() => { cancelInitialScroll(); stoppedScrollKeyRef.current = null; }}>
              <div className="chat-thread__inner">
                {historyControl}
                {renderThread(keyedThreadGroups)}
                {approvalTarget}
              </div>
            </div>

            <ScrollBlur className="chat-thread-blur" />

            {!inReport && messageNavigation.length >= 7 && <ChatMessageNavigator
              key={JSON.stringify([activeKey, historyPager.current?.sourceId])} threadRef={threadRef}
              entries={messageNavigation} onSelect={locateChatMessage}
              loadEarlier={earlierHistory.key === activeKey && earlierHistory.cursor && searchHistoryWindowKeyRef.current !== activeKey
                ? loadEarlierHistory : undefined}
              loadingEarlier={earlierHistory.loading} earlierFailed={earlierHistory.error} />}

            {!inReport && showSessionBoard && sessionBoardViewMode !== "chat" ? (
              <div className="chat-board-pane">
                <Suspense fallback={null}>
                  <SessionBoardView
                    key={activeSessionBoardScope}
                    result={sessionBoardForDisplay}
                    backendId={activeBackend}
                    agentId={agentOf(activeKey || "")}
                    sessionKey={activeKey || ""}
                    hostGeneration={`${connected ? "connected" : "disconnected"}:${capsEpoch}`}
                    loading={sessionBoardLoading}
                    mutating={sessionBoardMutating}
                    stale={sessionBoardStale}
                    onRefresh={() => setSessionBoardReload((value: any) => value + 1)}
                    onMove={moveSessionBoardWidget}
                    onRemove={(widget) => { void removeSessionBoardWidget(widget); }}
                    onGrant={(widget, decision) => { void decideSessionBoardGrant(widget, decision); }}
                  />
                </Suspense>
              </div>
            ) : null}

            {/* Connector requests, plan and input share the bottom dock outside the transcript. */}
            <div className="chat-botdock" data-native-ui-clip-edge="bottom"
              {...(activeAgentHeaderPanel ? { inert: "", "aria-hidden": true } : {})}>
            {showJump && (
              <button type="button" className="chat-jump" onClick={jumpToLatest} title={t("chat.jumpToLatest")}>
                ↓ {t("chat.latestMessage")}
              </button>
            )}
            {conversationDock}
            <div
              className="chat-composer"
              data-chat-composer
              onDrop={supportsActiveAttachments ? onDropFiles : undefined}
              onDragOver={supportsActiveAttachments ? (e) => e.preventDefault() : undefined}
            >
              {normalComposer && slashMenuNode}
              {normalComposer && queuedMessages}
              {normalComposer && selectionTools}
              {activeCaps?.runtimeFeatures?.resume === "unsupported" && <RuntimeResumeNotice />}
              {quoteBar}
              {attachments.length > 0 && (
                <div className="chat-att-row chat-att-row--pending">
                  {attachments.map((a: any) => (
                    <div
                      key={a.id}
                      className={
                        !a.kind || a.kind === "image" || a.kind === "video"
                          ? "chat-att-chip"
                          : "chat-att-chip chat-att-chip--file"
                      }
                    >
                      {!a.kind || a.kind === "image" ? (
                        <img src={a.nativeRef?.local ? `${a.dataUrl}&preview=1` : a.dataUrl} alt={a.name} />
                      ) : a.kind === "video" ? (
                        // 待发区也给视频真预览（首帧），而不是一个看不出内容的文件名。
                        <video src={a.dataUrl} title={a.name} preload="metadata" muted playsInline />
                      ) : (
                        <button type="button" className="chat-att-chip__open" title={`${t("chat.artifactsRevealInFolder")} · ${a.name}`}
                          onClick={() => void revealAttachmentFile({ name: a.name, src: a.dataUrl })}>
                          <ChatFileLabel name={a.name} />
                        </button>
                      )}
                      <button type="button" className="chat-att-x" onClick={() => removeAttachment(a.id)}
                        title={t("common.remove")} aria-label={`${t("common.remove")} ${a.name}`}>
                        <IconRemoveAttachment />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <ChatComposerTextarea
                ref={composerRef}
                value={input}
                placeholder={activeWriterHint || turnPlaceholder || t(inReport && !report.expanded ? "chat.pageArtifact.message" : "chat.composerPlaceholder", { name: sessionName(active) })}
                aria-describedby={activeWriterHint ? "chat-codex-writer-status" : undefined}
                onPaste={supportsActiveAttachments ? onPasteImages : undefined}
                onChange={(e) => composerChange(e.target.value)}
                onKeyDown={composerKeyDown}
              />
              {activeWriterHint && <div id="chat-codex-writer-status" role="status" className={input ? "chat-composer__writer-status" : "chat-composer__writer-status is-empty"}>{activeWriterHint}</div>}
              <input
                ref={fileInputRef}
                type="file"
                accept={attachAccept}
                multiple
                hidden
                onChange={(e) => {
                  onPickFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <div className="chat-composer__bar">
                <div className="chat-composer__left" title={activeRunInFlight ? t("chat.settingsNextTurn") : undefined}>
                  <div className="chat-composer__model-controls">

                    <span className={listLive ? undefined : "is-stale"}>
                      <ChatModelMenu
                        portalInDialog={inReport}
                        portalTo={pinned && !report.current ? "[data-pinned-reader]" : undefined}
                        buttonRef={modelButtonRef}
                        models={usesRuntimeModelPicker ? selectableModels.map((model: any) => ({ ...model, disabled: !!runtimeModels.data && !runtimeModels.data.selection.canSwitch
                          && (model as import("../../types").SessionRuntimeModel).bindingId !== runtimeModels.data?.selection.bindingId })) : selectableModels}
                        activeModel={displayModel}
                        activeProvider={displayModelProvider}
                        activeBindingId={displayBindingId}
                        activeModelProviderRef={displayModelProviderRef}
                        runtimeGroups={usesRuntimeModelPicker ? runtimeModels.catalog?.runtimes ?? [] : undefined}
                        onSelect={selectComposerModel}
                        loading={usesRuntimeModelPicker ? runtimeModels.loading : modelsLoading}
                        loadError={usesRuntimeModelPicker ? runtimeModels.error : modelsError}
                        onRefresh={refreshModelMenu}
                        disabled={nativeModelSelectionDisabled}
                        recoveryRequiredTokens={normalComposer ? recoveryRequiredTokens : undefined}
                        onDismissRecovery={dismissModelRecovery}
                      />
                    </span>
                  </div>
                  {effortControl && <ChatThinkFastMenu key={effortControlKey} {...effortControl} />}
                  <div className="chat-composer__permissions">
                    <ChatPermissionMenu
                      options={permissionOptions}
                      activeMode={activePermissionMode}
                      onSelect={(option) => { void changePermissionMode(option); }}
                      disabled={!connected}
                    />
                    {normalComposer && contextIndicator}
                  </div>
                </div>
                <div className="chat-composer__right">
                  {supportsActiveAttachments && (
                    <button
                      className="chat-iconbtn" data-icon-button=""
                      onClick={() => fileInputRef.current?.click()}
                      title={t(activeCaps?.attachments.file || activeCaps?.attachments.pdf ? "chat.attachFile" : "chat.attachImage")}
                    >
                      <IconClip />
                    </button>
                  )}
                  {activeRunInFlight || activePendingStop ? (
                    <button
                      type="button"
                      className="chat-iconbtn chat-send chat-stop"
                      onClick={abortActive}
                      disabled={activeRecoveryRequired || serviceRecoveryBusy || !!activePendingStop || (activeBackendDescriptor?.surfaces.durableChatStop === true && !connected)}
                      aria-busy={!!activePendingStop}
                      title={t(activePendingStop ? "chat.stopping" : "chat.stopGenerating")}
                    >
                      <IconStop pending={!!activePendingStop} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="chat-iconbtn chat-send"
                      data-send-entry="composerButton"
                      onClick={() => sendController.composerButton(activeKeyRef.current, () => { void submit(); })}
                      disabled={!activeSendReady || (!input.trim() && !attachments.length && !draftExcerpts.length)}
                      title={t("chat.send")}
                    >
                      <IconSend />
                    </button>
                  )}
                </div>
              </div>
            </div>
            </div>
          </>
        )}
        {normalComposer && statusNotices && <div className="chat-status-notices">{statusNotices}</div>}
      </section>
      {inReport && messageActions}
      </ReportChatSurface>
    </div>}
    </GroupMemberConnectionContext.Provider>
    {/* 右键菜单：提升到 Fragment 顶层（.chat-shell 外）供普通/沉浸两模式共用——
        position:fixed + state 驱动，DOM 位置不影响视觉；z 抬到沉浸层(1000)之上
        （ChatPage.css .chat-ctxmenu* 1199/1200）。 */}
    {agentMenu && (
      <>
        <div className="chat-ctxmenu__backdrop" onClick={() => setAgentMenu(null)} onWheel={() => setAgentMenu(null)}
          onContextMenu={(e) => { e.preventDefault(); setAgentMenu(null); }} />
        <div className="chat-ctxmenu chat-ctxmenu--agent ui-floating-surface" style={{
          "--chat-ctxmenu-x": `${agentMenu.x}px`,
          top: Math.min(agentMenu.y, window.innerHeight - 80),
        } as CSSProperties}>
          <button type="button" className="chat-ctxmenu__item"
            disabled={!GROUP_MEMBER_BACKEND_IDS.has(agentMenu.agent.backendId)}
            title={!GROUP_MEMBER_BACKEND_IDS.has(agentMenu.agent.backendId) ? t("groupChat.unsupportedBackend") : undefined}
            onClick={() => { setCreateDialog({ kind: "group", initial: agentMenu.agent }); setAgentMenu(null); }}>
            <span>{t("groupChat.createFromAgent")}</span>
          </button>
        </div>
      </>
    )}
    {creatingBackend && <Suspense fallback={null}>
      <AgentCreateModal key={creatingBackend.id} descriptor={creatingBackend}
        onClose={() => setCreateDialog(null)}
        onCreated={(_id, avatarSaved) => {
          if (avatarSaved) setAvatarVersion((v: any) => v + 1);
          void refreshSessions().catch(() => {});
        }} />
    </Suspense>}
    {createDialog?.kind === "group" && groupChatEnabled && (
      <Suspense fallback={null}>
        <GroupChatCreateModal
          initial={createDialog.initial}
          backends={chatBackendCatalog}
          agents={agents.map((g: any) => ({ backendId: backendOfKnownAgent(g.agentId), agentId: g.agentId,
            name: g.sessions[0].agentName || chatAgentDisplayName(g.agentId) }))}
          onClose={() => setCreateDialog(null)}
          onCreated={(groupId) => { void refreshGroupChats(); setOpenGroup({ groupId, activeKey }); }}
        />
      </Suspense>
    )}
    {!inReport && messageActions}

    {immersive && (
      <Suspense fallback={null}>
        <ImmersiveChat
          onExit={() => setImmersive(false)}
          phase={immersivePhase}
          live={immersiveLive}
          sendSeq={sendSeq}
          onHistoryInput={onThreadHistoryInput}
          onLeaveHistoryTop={() => setHistoryBoundaryKey(null)}
          historyControl={historyControl}
          approvalTarget={!inReport && activePluginConversation && <McpApprovalTarget immersive conversation={activePluginConversation}
            agentName={active ? sessionName(active) : undefined}
            enabled={routerLocation.pathname === "/chat" && !activeGroupId && historyVisible} />}
          unreadAnchor={unreadAnchor ?? undefined}
          onDropFiles={onDropFiles}
          input={input}
          setInput={composerChange}
          inputElRef={immersiveInputRef}
          onInputKeyDown={composerKeyDown}
          onInputPaste={onPasteImages}
          submit={(overrideText) => {
            sendController.immersiveButton(activeKeyRef.current, () => { void submit(overrideText); });
          }}
          sending={activeRunInFlight}
          abortActive={abortActive}
          stopping={!!activePendingStop}
          hasActiveSession={!!active}
          canSend={activeSendReady}
          writerHint={activeWriterHint}
          turnPlaceholder={turnPlaceholder}
          queuedMessages={queuedMessages}
          selectionTools={inReport ? null : selectionTools}
          hasExcerpts={draftExcerpts.length > 0}
          recoveryNotice={recoveryNotice}
          statusNotices={statusNotices}
          abortDisabled={activeRecoveryRequired || serviceRecoveryBusy || !!activePendingStop || (activeBackendDescriptor?.surfaces.durableChatStop === true && !connected)}
          slashMenu={inReport ? null : slashMenuNode}
          planDock={inReport ? null : planDock}
          slashOpen={slashOpen}
          connectionRequests={<>
            {immersive && watchRequests}
            {activeKey && (sidebarReadsStarted || historyVisible || historyLoaded) ? <Suspense fallback={null}><ChatConnectionRequests key={`immersive:${activeKey}`} backendId={activeBackend} agentId={agentOf(activeKey)} sessionKey={activeKey} visible={immersive && !activeGroupId && routerLocation.pathname === "/chat"} /></Suspense> : null}
          </>}
          attachments={attachments}
          removeAttachment={removeAttachment}
          quoteText={quote && quote.key === activeKey ? quote.text : null}
          quoteImages={quote?.key === activeKey ? <QuoteImages media={quote.media} /> : undefined}
          clearQuote={() => setQuote(null)}
          sessionTitle={active ? sessionName(active) : ""}
          sessionMeta={active ? <>{friendlySessionLabel(active, t)}
            {(activeHeaderStatus === "online" || activeHeaderStatus === "running") && (
              <ChatCronStatus placement="immersive" backendId={activeBackend} agentId={agentOf(active.key)} />
            )}</> : ""}

          liveStatusKind={active ? statusOf(active.key) : "offline"}
          activeAgentId={activeKey ? agentOf(activeKey) : null}
          activeBackendId={activeBackend}
          followUpsConnected={followUpsConnected}
          avatarVersion={avatarVersion}
          sessions={sessionMenuRows.map((s: any) => ({ ...s, active: s.key === activeKey }))}
          openSession={openSession}
          onRefresh={refreshChat}
          sessionLabel={active?.label ?? ""}
          onRenameSubmit={(label) => void renameSessionTo(label)}
          onDelete={deleteActiveSession}
          openLightbox={setLightbox}
          revealAttachmentFile={revealAttachmentFile}
          lightboxOpen={!!lightbox}
          onRespondPrompt={respondPrompt}
          messages={immersiveMessages}
          models={usesRuntimeModelPicker ? selectableModels.map((model: any) => ({ ...model, disabled: !!runtimeModels.data && !runtimeModels.data.selection.canSwitch
                        && (model as import("../../types").SessionRuntimeModel).bindingId !== runtimeModels.data?.selection.bindingId })) : selectableModels}
          displayModel={displayModel}
          changeModel={selectComposerModel}
          activeBindingId={displayBindingId}
          activeModelProviderRef={displayModelProviderRef}
          runtimeGroups={usesRuntimeModelPicker ? runtimeModels.catalog?.runtimes ?? [] : undefined}
          activeModelProvider={displayModelProvider}
          modelsLoading={usesRuntimeModelPicker ? runtimeModels.loading : modelsLoading}
          modelsError={usesRuntimeModelPicker ? runtimeModels.error : modelsError}
          refreshModels={refreshModelMenu}
          modelSelectionDisabled={nativeModelSelectionDisabled}
          modelButtonRef={immersiveModelButtonRef}
          recoveryRequiredTokens={recoveryRequiredTokens}
          onDismissModelRecovery={dismissModelRecovery}
          permissionOptions={permissionOptions}
          permissionMode={activePermissionMode}
          changePermissionMode={(option) => { void changePermissionMode(option); }}
          permissionSelectionDisabled={!connected}
          listLive={listLive}
          thinkingControl={effortControl ? { key: effortControlKey, props: effortControl } : undefined}
          contextIndicator={inReport ? null : contextIndicator}
          listening={listening}
          toggleTalk={toggleTalk}
          sttSupported={sttSupported}
          onAttachClick={() => fileInputRef.current?.click()}
          supportsAttachments={supportsActiveAttachments}
        />
      </Suspense>
    )}
    </ChatMediaContext.Provider>
    </FollowUpChatProvider>
    </ChatCronProvider>
    </ChatInspirationOpenContext.Provider>
    </ChatReportOpenContext.Provider>
  );
}
