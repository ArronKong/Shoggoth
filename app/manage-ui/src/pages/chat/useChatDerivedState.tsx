// Extracted useChatDerivedState domain hook from ChatPageApp.
import { Fragment,useCallback,useEffect,useLayoutEffect,useMemo } from "react";
import { formatChatTime as absTime } from "../../lib/chatTime";
import { chatRunWaitActivity,withStartupWait } from "../../lib/chatRunWait";
import ChatResponseMetadata from "../ChatResponseMetadata";
import { listBackgroundTasks } from "../../api/client";
import type { BackgroundTask,BackgroundTaskStatus } from "../../types";
import BackgroundTaskCard from "../chat-background-task/BackgroundTaskCard";
import { readableAnnotationText } from "../../lib/chatExcerpts";
import { readableAnnotationReply } from "../../lib/chatAnnotations";
import { toSanitizedMarkdownHtml } from "../../lib/markdown";
import ChatMarkdown from "../../components/ChatMarkdown";
import { readXHighCache,writeXHighCache,probeXHigh } from "../../lib/thinkingCapability";
import { extractAgentMedia } from "../../lib/agentMedia";
import {
findChatSearchMessage,
keyedChatChildren,
keyedChatGroups,parseQuoteFromText
} from "../../lib/chatRuntime";
import { type ChatMessageNavigationEntry } from "../ChatMessageNavigator";
import { anchorUnreadMessage } from "../../lib/chatUnread";
import { CHAT_MEDIA_READY_EVENT } from "../../lib/chatReplyScroll";
import {
chatPromptAttentionOf,type ChatPromptEntry
} from "../ChatPromptCard";
import { stepsFromParts,mergeNativeTurnSteps as mergeObservedTurnSteps,toolActivityTitle,type TurnStep } from "../../lib/turnTimeline";
import {
usesLegacyThinkingDefaults
} from "./chatCapabilities";
import type { ImmersiveMessage } from "../immersive/ImmersiveChat";
import type { ImmersivePhase } from "../immersive/immersiveBg";
import type { ImmersiveLiveStatus,ImmersiveLiveTool } from "../immersive/ImmersiveStatusLine";
import { MESSAGE_PINNING_ENABLED } from "../ChatMessageActions";
import {
getGroupChat,
getGroupContinuation
} from "../../api/client";


import {
offersCompactContext,ChatMsg,
ChatTurnActivity,
activityOwnerOf,
visibleTimelineSteps,
agentOf,msgText,isInjectedPrompt,isNoiseForPreview,stripPreviewMd,Group,isErrorTurn,groupSnippet,
readableGroupPart,messageExcerptSource,chatErrorPresentation,messageImage,
messageFile,hasMediaLinkCandidate,
isPendingTailPart,keyThreadGroups
} from "./chatMessageModel";
import {
renderActivityBubble,QuotedMessageRefs,renderPageArtifactCards
} from "./ChatThreadView";


export interface UseChatDerivedStateParams {
  groups: any;
  pinnedIds: Set<string>;
  activeKey: any;
  liveTimelinesRef: any;
  observedRunBySessionRef: any;
  liveStepsFor: any;
  subagentActivity: any;
  subagentRevision: any;
  shownGroups: Group[];
  activeRunInFlight: any;
  runWaitBySession: any;
  openTimelineModal: any;
  timelineModal: any;
  latestSend: any;
  historyVisible: any;
  activeGroupId: any;
  immersive: any;
  activeAgentHeaderPanel: any;
  showSessionBoard: any;
  sessionBoardViewMode: any;
  t: any;
  clearLocatedMessageRef: any;
  threadRef: React.RefObject<HTMLDivElement | null>;
  groupRefs: React.MutableRefObject<Map<string, HTMLDivElement>>;
  cancelInitialScroll: any;
  prependAnchorRef: any;
  unreadLandingRef: any;
  setUnreadAnchor: any;
  atBottomRef: any;
  replyScroll: any;
  settledKeyRef: any;
  unreadScrollCleanupRef: any;
  updateJumpVisibility: any;
  pendingSearchJump: any;
  historyLoaded: any;
  openingSessionRef: any;
  pendingSearchJumpKeyRef: any;
  searchJumpRequestTokenRef: any;
  setPendingSearchJump: any;
  latestMessagePartsRef: any;
  followNewContent: any;
  setToast: any;
  send: any;
  prepareHistoryMessages: any;
  searchJumpTokenRef: any;
  activeKeyRef: any;
  decorateHistoryWithLiveState: any;
  archivePrefixRef: any;
  archivePagesRef: any;
  archiveGenerationRef: any;
  historyPager: any;
  earlierHistoryRef: any;
  setEarlierHistory: any;
  setArchive: any;
  messagesRef: any;
  setMessages: any;
  historyLoadedRef: any;
  historyVisibleRef: any;
  setHistoryLoaded: any;
  setHistoryVisible: any;
  setHistoryError: any;
  searchHistoryWindowKeyRef: any;
  groupChatEnabled: any;
  refreshGroupChats: any;
  activeGroupIdRef: any;
  setImmersive: any;
  setOpenGroup: any;
  chatCaps: any;
  setBackgroundTasks: any;
  backgroundRevision: any;
  backgroundPoll: any;
  backgroundTasks: any;
  setBackgroundPoll: any;
  setOpenBackgroundTask: any;
  activeBackend: any;
  unreadAnchor: any;
  renderErrorRecovery: any;
  retryErrorGroup: any;
  compactContext: any;
  copyText: any;
  quoteGroup: any;
  deleteGroup: any;
  openMenu: any;
  imageContext: any;
  activeLegacyHtmlPolicy: any;
  jumpToQuoted: any;
  pinGroup: any;
  messages: ChatMsg[];
  activeBackendDescriptor: any;
  usesRuntimeModelPicker: any;
  nativeModelSelectionDisabled: any;
  active: any;
  backendOfSession: any;
  connected: any;
  connectedBackends: any;
  sending: any;
  startingBackends: any;
  displayedRuntimeModel: any;
  selectableModels: any;
  inheritedRuntimeDefault: any;
  chatBackendDescriptors: any;
  xhighOk: any;
  runtimeModels: any;
  thinkLabel: any;
  fastByKey: any;
  patchSession: any;
  sessionsRef: any;
  setFastByKey: any;
  displayBindingId: any;
  displayModelProviderRef: any;
  setXhighOk: any;
}

export function useChatDerivedState(params: UseChatDerivedStateParams) {
  const {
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
    latestSend,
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
  } = params;

  const { activityByOwner, activityFooterGroups, pendingActivityOwners, liveTurn } = useMemo(() => {
    type ActivityOwner = ReturnType<typeof activityOwnerOf>;
    const activityByOwner = new Map<ActivityOwner, ChatTurnActivity>();
    const activityFooterGroups = new Map<ActivityOwner, Group>();
    const pendingActivityOwners = new Set<ActivityOwner>();
    const pendingGroup = [...groups].reverse().find(group => group.role === "assistant" && group.msgs.some((message: any) => message.pending));
    const pending = pendingGroup?.msgs.find((message: any) => message.pending);
    const timeline = activeKey ? liveTimelinesRef.current.get(activeKey) : undefined;
    const nativeRun = timeline?.nativeRunId ?? pending?.nativeRunId;
    const observedRun = activeKey ? observedRunBySessionRef.current.get(activeKey) : undefined;
    const liveSteps = pending ? liveStepsFor(pending) : [];
    const liveToolIds = new Set(liveSteps.map((step: any) => step.toolCallId).filter(Boolean));
    const recoveredSteps: TurnStep[] = [];
    for (const group of groups) {
      if (group.role !== "assistant" && group.role !== "system") continue;
      const last = group.msgs[group.msgs.length - 1];
      // Native terminal errors are system bubbles. Their footer owns the same
      // turn's activity even when no assistant answer was produced.
      if (!last.pending && !last.notice && !last.divider && group.msgs.some((message: any) => message.ts) && group.msgs.some((message: any) => message.actionId)
        && group.msgs.some((message: any) => message.parts.some((part: any) => part.type === "text" && part.text?.trim()))) {
        activityFooterGroups.set(activityOwnerOf(last), group);
      }
      if (group.role !== "assistant") continue;
      for (const message of group.msgs) {
        const owner = activityOwnerOf(message);
        const runId = message.activityRunId || message.nativeRunId;
        // Sealing commentary creates a new pending message but keeps the same live turn.
        // Legacy histories may lack a Run ID; use the original tool identity within the pending group.
        const ownsLiveActivity = pending && !message.notice && !message.divider && !message.local && !message.proactiveNoticeId && !message.backgroundReport && (message === pending
          || (timeline?.activityId !== undefined && message.interimActivityId === timeline.activityId)
          || (nativeRun && message.nativeRunId === nativeRun)
          || (observedRun && message.activityRunId === observedRun)
          || (!runId && group === pendingGroup && liveToolIds.size > 0 && message.parts.some((part: any) =>
            part.type === "timeline" && part.steps?.some((step: any) => step.toolCallId && liveToolIds.has(step.toolCallId)))));
        if (ownsLiveActivity) pendingActivityOwners.add(owner);
        for (const part of message.parts) {
          if (part.type !== "timeline" || !part.steps?.length) continue;
          const visibleSteps = visibleTimelineSteps(part.steps, true);
          if (!visibleSteps.length) continue;
          // The reducer already has process data carried by local interim bubbles.
          if (ownsLiveActivity && !nativeRun && (!message.keepLiveLayout || message.id || message.canonicalSourceEventId)) {
            const prefix = message.actionId ?? recoveredSteps.length;
            recoveredSteps.push(...visibleSteps.map(step => ({ ...step, id: `history:${prefix}:${step.id}` })));
          }
          const steps = subagentActivity.project(activeKey || "", visibleSteps, runId);
          // A native turn's process can precede a steering user bubble.
          if (!activityByOwner.has(owner) || part.liveTimeline) activityByOwner.set(owner, { steps, live: part.liveTimeline,
            runId, timing: part.turnTiming, recoveredSteps: part.recoveredSteps && visibleTimelineSteps(part.recoveredSteps, true) });
        }
      }
    }
    const activity = liveSteps.length || recoveredSteps.length
      ? { steps: subagentActivity.project(activeKey || "", mergeObservedTurnSteps(recoveredSteps, liveSteps), observedRun),
        live: true, runId: observedRun, recoveredSteps }
      : pending ? activityByOwner.get(activityOwnerOf(pending)) : undefined;
    const liveTurn = pendingGroup && pending ? { group: pendingGroup, pending, activity, id: timeline?.activityId } : undefined;
    return { activityByOwner, activityFooterGroups, pendingActivityOwners, liveTurn };
  }, [groups, activeKey, subagentActivity, subagentRevision]);
  // Keep the preview mounted as commentary is sealed or the reply resumes after user input.
  const keyedShownGroups = useMemo(() => keyedChatGroups(shownGroups).map(group =>
    group.item === liveTurn?.group && liveTurn.id !== undefined
      ? { ...group, key: `group:live-activity:${liveTurn.id}` } : group
  ), [shownGroups, liveTurn?.group, liveTurn?.id]);
  const livePending = liveTurn?.pending;
  const startupWait = activeKey && activeRunInFlight ? runWaitBySession[activeKey] : undefined;
  // Routine startup phases keep the loader compact until live activity arrives.
  const maintenanceWait = startupWait?.kind === "queued" || startupWait?.stage === "compacting" || startupWait?.stage === "reconnecting"
    ? chatRunWaitActivity(startupWait) : undefined;
  const activeTurnActivity = livePending?.finalReplyStreaming ? undefined : maintenanceWait
    ? { ...liveTurn?.activity, live: true, steps: withStartupWait(liveTurn?.activity?.steps ?? [], maintenanceWait) }
    : liveTurn?.activity;
  const livePreview = renderActivityBubble(activeTurnActivity, openTimelineModal);
  const liveTail = livePending?.parts.filter((part: any) => part.type !== "prompt").at(-1);
  const liveLoading = !livePending?.finalReplyStreaming && liveTail?.type === "text" && !liveTail.text?.trim()
    && !livePending?.parts.some((part: any) => part.type === "prompt" && part.promptEntry && chatPromptAttentionOf([part.promptEntry]));
  const liveBubble = useMemo(() => (livePreview || liveLoading ? {
    preview: livePreview,
    onOpen: livePreview && activeTurnActivity ? () => openTimelineModal(activeTurnActivity) : undefined,
  } : undefined), [livePreview, liveLoading, activeTurnActivity, openTimelineModal]);
  const footerActivityFor = useCallback((group: Group, message: ChatMsg) => {
    const owner = activityOwnerOf(message);
    return activityFooterGroups.get(owner) === group && !pendingActivityOwners.has(owner) ? activityByOwner.get(owner) : undefined;
  }, [activityFooterGroups, pendingActivityOwners, activityByOwner]);
  // Tool-only and stopped replies can have an activity record without an action footer.
  const standaloneActivityFor = useCallback((message: ChatMsg) => {
    const owner = activityOwnerOf(message);
    return !activityFooterGroups.has(owner) && !pendingActivityOwners.has(owner) && message.parts.some(part => part.type === "timeline")
      ? activityByOwner.get(owner) : undefined;
  }, [activityFooterGroups, pendingActivityOwners, activityByOwner]);
  const modalTimeline = timelineModal?.sessionKey === activeKey ? timelineModal : null;
  const modalRecoveredSteps = modalTimeline?.timeline?.activityId !== undefined && modalTimeline.timeline.activityId === liveTurn?.id
    ? liveTurn?.activity?.recoveredSteps ?? modalTimeline.recoveredSteps : modalTimeline?.recoveredSteps;
  const modalNativeRunId = modalTimeline?.timeline?.nativeRunId;
  const modalNativeActivity = modalNativeRunId ? [...activityByOwner.values()].find(activity => activity.runId === modalNativeRunId) : undefined;
  const modalProgressIds = new Set((modalNativeActivity?.steps ?? modalTimeline?.steps ?? [])
    .filter((step: any) => step.activity).map((step: any) => step.id));
  const showModalStep = (step: TurnStep) => !step.activity || modalProgressIds.has(step.id);
  const modalSteps = modalTimeline ? subagentActivity.project(modalTimeline.sessionKey,
    modalTimeline.timeline ? withStartupWait(mergeObservedTurnSteps(
      (modalRecoveredSteps ?? []).filter(showModalStep), visibleTimelineSteps(modalTimeline.timeline.steps, true).filter(showModalStep)),
      modalTimeline.timeline === liveTimelinesRef.current.get(modalTimeline.sessionKey)
        ? runWaitBySession[modalTimeline.sessionKey] : undefined) : visibleTimelineSteps(modalTimeline.steps, true), modalTimeline.runId) : [];
  const modalStatus = modalTimeline?.timeline?.status ?? "done";
  const modalTiming = modalTimeline?.timeline?.timing ?? modalTimeline?.timing;
  // A part key hashes its complete structured payload, including hidden tool
  // timelines. Composer and toolbar state must not repeatedly serialize the
  // settled transcript. Rebuild only when its projection changes; keep the same
  // key helpers so streaming slots, duplicate ids and archive prepends retain
  // their existing identity rules.
  const keyedThreadGroups = useMemo(() => keyThreadGroups(keyedShownGroups), [keyedShownGroups]);
  const latestReplyMessages = useMemo(() => {
    const replies = new Set<ChatMsg>();
    if (latestSend?.key !== activeKey) return replies;
    for (let index = keyedShownGroups.length - 1; index >= 0; index--) {
      const { item: group } = keyedShownGroups[index];
      if (group.role === "user" && group.msgs.some(message => !isInjectedPrompt(message))) return replies;
      if (group.role === "assistant") {
        for (const message of group.msgs) {
          if (!message.local && !message.automation && !message.proactiveNoticeId && !message.backgroundReport) replies.add(message);
        }
      }
    }
    return new Set<ChatMsg>();
  }, [activeKey, keyedShownGroups, latestSend]);
  const showMessageNavigator = !!(activeKey && historyVisible && !activeGroupId && !immersive && !activeAgentHeaderPanel
    && (!showSessionBoard || sessionBoardViewMode === "chat"));
  const messageNavigation = useMemo(() => {
    const entries: ChatMessageNavigationEntry[] = [];
    if (!showMessageNavigator) return entries;
    let awaitingReply: ChatMessageNavigationEntry | undefined;
    for (const { key: groupKey, item: group, messages: groupMessages } of keyedThreadGroups) {
      for (const { item: message, key: messageKey } of groupMessages) {
        if (message.divider) awaitingReply = undefined;
        if (message.role === "user") {
          awaitingReply = undefined;
          if (message.local || isNoiseForPreview(message)) continue;
          const text = stripPreviewMd(readableAnnotationText(msgText(message)).slice(0, 512))
            || message.files?.map(file => file.name).join(", ")
            || (message.images?.length ? t("chat.messageNavigatorImages", { count: message.images.length }) : "");
          if (!text) continue;
          awaitingReply = { groupKey, messageKey, text, ts: message.ts };
          entries.push(awaitingReply);
        } else if (awaitingReply && message.role === "assistant" && !message.pending && !message.finalReplyStreaming
          && !message.interimReply && !message.notice && !message.stopReason?.includes("error")
          && !message.local && !message.automation && !message.proactiveNoticeId && !message.backgroundReport) {
          const part = message.parts.find(part => part.type === "text" && !part.activity && part.text?.trim());
          const reply = part ? stripPreviewMd(readableAnnotationReply(part.text ?? "", group.annotations.replies.get(part)).slice(0, 512)) : "";
          if (reply) {
            awaitingReply.reply = reply;
            awaitingReply = undefined;
          }
        }
      }
    }
    return entries;
  }, [keyedThreadGroups, showMessageNavigator, t]);

  useLayoutEffect(() => () => clearLocatedMessageRef.current?.(), [activeKey]);
  const locateChatMessage = useCallback((
    { groupKey, messageKey }: Pick<ChatMessageNavigationEntry, "groupKey" | "messageKey">,
    allowGroupFallback = false,
  ) => {
    const thread = threadRef.current;
    const group = groupRefs.current.get(groupKey);
    const owner = group?.querySelector<HTMLElement>(`[data-message-key="${CSS.escape(messageKey)}"]`);
    const bubble = owner?.querySelector<HTMLElement>(":scope > :is(.chat-bubble, .chat-att-row)");
    const target = bubble ?? (allowGroupFallback ? group : undefined);
    if (!activeKey || !thread?.clientHeight || !target || !thread.contains(target)) return false;
    cancelInitialScroll();
    prependAnchorRef.current = null;
    const landing = unreadLandingRef.current;
    if (landing?.key === activeKey && landing.pending) {
      landing.pending = false;
      setUnreadAnchor({ key: activeKey, messageId: null, pending: false });
    }
    atBottomRef.current = false;
    replyScroll.reset();
    settledKeyRef.current = activeKey;
    unreadScrollCleanupRef.current = anchorUnreadMessage(thread, target);
    updateJumpVisibility();

    clearLocatedMessageRef.current?.();
    owner?.setAttribute("data-chat-message-located", "");
    const clear = () => {
      clearTimeout(timer);
      owner?.removeAttribute("data-chat-message-located");
      clearLocatedMessageRef.current = null;
    };
    const timer = setTimeout(clear, 1600);
    clearLocatedMessageRef.current = clear;
    return true;
  }, [activeKey, cancelInitialScroll, replyScroll, updateJumpVisibility]);
  // Keep the previous reply laid out when the loading bubble becomes the newest reply.
  const latestAssistantMessageKeys = useMemo(() => {
    const keys = new Set<string>();
    for (let gi = keyedThreadGroups.length - 1; gi >= 0; gi -= 1) {
      const group = keyedThreadGroups[gi];
      if (group.item.role !== "assistant") continue;
      for (let mi = group.messages.length - 1; mi >= 0; mi -= 1) {
        const message = group.messages[mi];
        if (message.item.parts.some((part) => part.type === "text" && part.text?.trim())) keys.add(message.key);
        if (keys.size === 2) return keys;
      }
    }
    return keys;
  }, [keyedThreadGroups]);
  const latestUserMessageKey = useMemo(() => {
    for (let gi = keyedThreadGroups.length - 1; gi >= 0; gi -= 1) {
      const group = keyedThreadGroups[gi];
      if (group.item.role === "user") return group.messages[group.messages.length - 1]?.key;
    }
    return undefined;
  }, [keyedThreadGroups]);
  const matchedSearchMessage = useMemo(() => {
    if (!pendingSearchJump || activeKey !== pendingSearchJump.key) return undefined;
    return findChatSearchMessage(keyedThreadGroups, pendingSearchJump);
  }, [activeKey, keyedThreadGroups, pendingSearchJump]);

  // Consume a search jump only after canonical history has rendered. Ref
  // callbacks are committed before layout effects. Keep the selected message
  // in view as nearby history bubbles finish laying out.
  useLayoutEffect(() => {
    if (!pendingSearchJump || !historyLoaded || openingSessionRef.current || !matchedSearchMessage
      || !locateChatMessage(matchedSearchMessage, true)) return;
    const targetId = pendingSearchJump.messageId;
    const { message } = matchedSearchMessage;
    const activity = targetId && message.id !== targetId && message.parts.some(part => part.type === "timeline")
      ? activityByOwner.get(activityOwnerOf(message)) : undefined;
    if (activity) openTimelineModal(activity);
    pendingSearchJumpKeyRef.current = null;
    searchJumpRequestTokenRef.current = null;
    setPendingSearchJump(null);
  }, [activityByOwner, historyLoaded, locateChatMessage, matchedSearchMessage, openTimelineModal, pendingSearchJump]);

  useLayoutEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    // Message wrappers use display:contents, so measure their rendered children.
    // Skip empty (hidden tool/thinking) messages, without treating an entire
    // same-role group as the last message.
    const messageNodes = thread.querySelectorAll("[data-message-key]");
    latestMessagePartsRef.current = [];
    for (let i = messageNodes.length - 1; i >= 0; i--) {
      const parts = Array.from(messageNodes[i].children).filter((part) => part.getClientRects().length > 0);
      if (!parts.length) continue;
      latestMessagePartsRef.current = parts;
      break;
    }
    updateJumpVisibility();
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        if (replyScroll.active) followNewContent();
        updateJumpVisibility();
      });
    });
    thread.addEventListener(CHAT_MEDIA_READY_EVENT, followNewContent);
    const targets = [thread, thread.firstElementChild,
      thread.parentElement?.querySelector(".chat-topdock"),
      thread.parentElement?.querySelector(".chat-botdock")];
    for (const target of targets) if (target) observer.observe(target);
    return () => {
      observer.disconnect();
      thread.removeEventListener(CHAT_MEDIA_READY_EVENT, followNewContent);
      if (frame !== null) cancelAnimationFrame(frame);
      latestMessagePartsRef.current = [];
    };
  }, [activeKey, keyedThreadGroups, immersive, sessionBoardViewMode, followNewContent, replyScroll, updateJumpVisibility]);

  // Older hits can fall outside the current history page. Exact search IDs
  // allow the legacy history lookup to recover the message.
  useEffect(() => {
    if (!pendingSearchJump || !historyLoaded || openingSessionRef.current || activeKey !== pendingSearchJump.key
      || matchedSearchMessage) return;
    const target = pendingSearchJump;
    if (!target.sessionId || !target.messageId) {
      pendingSearchJumpKeyRef.current = null;
      setPendingSearchJump(null);
      setToast({ text: t("chat.globalSearchLocateFailed"), kind: "error" });
      setTimeout(() => setToast(null), 2600);
      return;
    }
    if (searchJumpRequestTokenRef.current === target.token) return;
    searchJumpRequestTokenRef.current = target.token;
    void (async () => {
      try {
        const response = await send("chat.history", {
          sessionKey: target.key,
          agentId: target.agentId,
          sessionId: target.sessionId,
          messageId: target.messageId,
          limit: 1000,
        });
        const raw = response?.payload?.messages;
        if (!Array.isArray(raw)) throw new Error("chat.history returned no messages array");
        const prepared = await prepareHistoryMessages(target.key, raw);
        if (!prepared.some((message: any) => message.id === target.messageId)) {
          throw new Error("target message missing from history window");
        }
        if (searchJumpTokenRef.current !== target.token || activeKeyRef.current !== target.key) return;
        const visible = decorateHistoryWithLiveState(target.key, prepared);
        archivePrefixRef.current = { key: "", msgs: [] };
        archivePagesRef.current = null;
        archiveGenerationRef.current++;
        historyPager.reset(target.key);
        const earlier = { key: target.key, cursor: null, loading: false, error: false };
        earlierHistoryRef.current = earlier; setEarlierHistory(earlier);
        setArchive({ key: target.key, status: "loaded", count: 0 });
        messagesRef.current = visible;
        setMessages(visible);
        historyLoadedRef.current = true;
        historyVisibleRef.current = true;
        setHistoryLoaded(true);
        setHistoryVisible(true);
        setHistoryError(null);
        searchHistoryWindowKeyRef.current = target.key;
      } catch {
        if (searchJumpTokenRef.current !== target.token || activeKeyRef.current !== target.key) return;
        pendingSearchJumpKeyRef.current = null;
        searchJumpRequestTokenRef.current = null;
        setPendingSearchJump(null);
        setToast({ text: t("chat.globalSearchLocateFailed"), kind: "error" });
        setTimeout(() => setToast(null), 2600);
      }
    })();
  }, [activeKey, decorateHistoryWithLiveState, historyLoaded, matchedSearchMessage,
    historyPager, pendingSearchJump, prepareHistoryMessages, send, t]);
  // 沉浸模式消息流：把 shownGroups 预渲染成简单判别联合（ImmersiveMessage），避免 ImmersiveChat
  // 耦合 ChatPage 内部 Group/ChatMsg 类型。正文/图片/非图附件之外，错误泡（×N/hover 原文/重试）、
  // 注入灰条（per-message 判定——旧版整组丢弃会连累相邻真实消息一起消失）、封存/模型切换分隔线、
  // 审批卡、流式光标、回合动态和加载内容随判别字段带过去。
  // 交互用无参闭包（onRetry），Group 本体不出 ChatPage；闭包不进 deps——memo 随 keyedShownGroups
  // （即 messages）重算，捕获的总是当轮的新函数。
  const openContinuationGroup = useCallback(async (sessionKey: string, message: ChatMsg) => {
    const target = message.groupContinuation;
    if (!groupChatEnabled || activeKeyRef.current !== sessionKey || !message.id || !target) return;
    try {
      const { target: verified } = await getGroupContinuation(agentOf(sessionKey), sessionKey, message.id);
      if (verified?.groupId !== target.groupId || verified.ownerScope !== target.ownerScope
        || verified.sourceEventId !== target.sourceEventId) throw new Error();
      const group = await getGroupChat(target.groupId);
      await refreshGroupChats();
      if (activeKeyRef.current !== sessionKey || activeGroupIdRef.current) return;
      if (group.group.id !== target.groupId || group.ownerScope !== target.ownerScope || group.group.status !== "active") throw new Error();
      setImmersive(false);
      setOpenGroup({ groupId: target.groupId, activeKey: sessionKey, continuationOwnerScope: target.ownerScope });
    } catch {
      if (activeKeyRef.current === sessionKey) setToast({ kind: "error", text: t("chat.originalGroupUnavailable") });
    }
  }, [groupChatEnabled, refreshGroupChats, t]);
  const renderGroupContinuation = useCallback((message: ChatMsg) => (
    groupChatEnabled && activeKey && message.groupContinuation && message.id
      ? <button key={`continuation:${message.id}`} type="button" className="chat-continuation-action"
          onClick={() => void openContinuationGroup(activeKey, message)}>{t("chat.openOriginalGroup")}</button>
      : null
  ), [groupChatEnabled, activeKey, openContinuationGroup, t]);

  const backgroundTasksSupported = !!(activeKey && chatCaps[agentOf(activeKey)]?.backgroundTasks);
  useEffect(() => {
    if (!activeKey || !backgroundTasksSupported) { setBackgroundTasks(null); return; }
    const controller = new AbortController(), key = activeKey;
    listBackgroundTasks(key, controller.signal).then(result => {
      if (!controller.signal.aborted) setBackgroundTasks({ key, tasks: result.tasks });
    }, () => { /* cards are optional; the chat stays usable */ });
    return () => controller.abort();
  }, [activeKey, backgroundTasksSupported, backgroundRevision, backgroundPoll]);
  const liveBackgroundTasks = !!backgroundTasks?.tasks.some((task: any) => (["starting", "queued", "running", "stopping",
    "waiting_approval", "waiting_input"] as BackgroundTaskStatus[]).includes(task.status));
  useEffect(() => {
    // Run-state changes (queued, running, waiting) are not pushed; refresh the card while a task is unfinished.
    if (!liveBackgroundTasks) return;
    const timer = setInterval(() => setBackgroundPoll((value: any) => value + 1), 4000);
    return () => clearInterval(timer);
  }, [liveBackgroundTasks]);
  const backgroundTasksByMessage = useMemo(() => {
    const cards = new Map<ChatMsg, BackgroundTask[]>();
    if (!activeKey || backgroundTasks?.key !== activeKey || !backgroundTasks.tasks.length) return cards;
    const tasks = backgroundTasks.tasks;
    const runs = new Set(tasks.filter((task: any) => !task.selection).map((task: any) => task.sourceRunId));
    const sources = new Set(tasks.flatMap((task: any) => task.selection ? [task.selection.eventId] : []));
    const runAnchors = new Map<string, ChatMsg>();
    const sourceAnchors = new Map<string, ChatMsg>();
    for (const { item: group } of keyedShownGroups) for (const message of group.msgs) {
      if (message.backgroundReport) continue;
      if (message.role === "assistant" && message.nativeRunId && runs.has(message.nativeRunId)) runAnchors.set(message.nativeRunId, message);
      if (sources.size && !message.pending && (message.role === "user" || message.role === "assistant")) {
        for (const id of [message.canonicalSourceEventId, ...(message.sourceEventIds ?? []), ...message.parts.map(part => part.sourceEventId)]) {
          if (id && sources.has(id)) sourceAnchors.set(id, message);
        }
      }
    }
    for (const task of tasks) {
      const anchor = task.selection ? sourceAnchors.get(task.selection.eventId) : task.sourceRunId ? runAnchors.get(task.sourceRunId) : undefined;
      if (!anchor) continue;
      const attached = cards.get(anchor);
      if (attached) attached.push(task);
      else cards.set(anchor, [task]);
    }
    return cards;
  }, [activeKey, backgroundTasks, keyedShownGroups]);
  const openTaskDetails = useCallback((taskId: string, sideChat?: boolean) => {
    if (activeKey && activeKey === activeKeyRef.current && !activeGroupIdRef.current) setOpenBackgroundTask({ key: activeKey, taskId, sideChat });
  }, [activeKey]);
  const renderBackgroundTasks = useCallback((message: ChatMsg) => (backgroundTasksByMessage.get(message) ?? []).map(task =>
    <BackgroundTaskCard key={`background-task:${task.taskId}`} task={task} sourceSessionKey={activeKey ?? undefined}
      onOpen={() => openTaskDetails(task.taskId, Boolean(task.selection))} />),
  [activeKey, backgroundTasksByMessage, openTaskDetails]);

  const immersiveMessages = useMemo(() => {
    if (!immersive) return [];
    const out: ImmersiveMessage[] = [];
    const pagePreviewScope = JSON.stringify([activeBackend, activeKey]);
    for (const { item: g, key: groupRenderKey, messages: keyedMessages } of keyedThreadGroups) {
      // 封存分隔线 / 模型切换提示行（parts 为空，旧版被「有正文才保留」过滤吃掉）
      if (g.msgs.length === 1 && (g.msgs[0].divider || g.msgs[0].notice)) {
        const n = g.msgs[0];
        const d = n.divider;
        const when = d?.sealedAt ? absTime(d.sealedAt) : "";
        out.push({
          id: groupRenderKey,
          role: "system",
          kind: "divider",
          html: "",
          images: [],
          footer: "",
          dividerLabel: d
            ? `${d.fromReset ? t("chat.archiveResetAt", { time: when }) : t("chat.archiveEarlierAt", { time: when })}${d.truncated ? ` · ${t("chat.archiveTruncated")}` : ""}`
            : n.notice === "runInterrupted" ? t("chat.runInterruptedNotice")
              : n.notice === "processComplete" ? t("chat.processCompleteNotice")
              : `${t("chat.modelSwitchedNotice")}${n.model ? ` · ${n.model}` : ""}`,
          dividerTitle: d ? undefined : n.parts.find((p) => p.text)?.text || undefined,
        });
        continue;
      }
      // 逐条分类：错误 / 本地 slash 结果 / 注入伪 user 各自成段，普通对话连续消息并成一段
      type Seg = { cls: "chat" | "injected" | "error" | "local"; msgs: ChatMsg[] };
      const segs: Seg[] = [];
      const annotationsByPart = new Map(keyedMessages.flatMap(message => message.parts.flatMap(part =>
        part.annotations ? [[part.item, part.annotations] as const] : [])));
      const replyByPart = g.annotations.replies;
      const hasAnnotations = (message: ChatMsg) => message.parts.some(part => annotationsByPart.has(part));
      for (const m of g.msgs) {
        const cls: Seg["cls"] =
          m.local
            ? "local"
            : m.role === "system" || isErrorTurn(m)
              ? "error"
              : m.role === "user" && isInjectedPrompt(m)
                ? "injected"
                : "chat";
        const lastSeg = segs[segs.length - 1];
        if (lastSeg && lastSeg.cls === "chat" && cls === "chat" && m.actionId !== unreadAnchor?.messageId
          && !hasAnnotations(m) && !hasAnnotations(lastSeg.msgs[lastSeg.msgs.length - 1])
          && !m.parts.some(part => part.type === "timeline")) lastSeg.msgs.push(m);
        else segs.push({ cls, msgs: [m] });
      }
      // 时间常显，模型随消息操作显隐；挂在组的最后一个保留段上。
      const last = g.msgs[g.msgs.length - 1];
      const ts = g.ts ?? last?.ts;
      const model = last?.model && last.model !== "gateway-injected" ? last.model : "";
      const metadata = [...g.msgs].reverse().find(message => message.responseMetadata)?.responseMetadata;
      const footer = ts ? absTime(ts) : "";
      const footerModel = metadata?.models?.length || model
        ? <ChatResponseMetadata metadata={metadata} fallbackModel={model} /> : undefined;

      const entries: ImmersiveMessage[] = [];
      const pageCards = g.msgs.flatMap(message => message.parts.some(part => part.type === "page_artifact")
        ? renderPageArtifactCards(keyedChatChildren(message, "part", message.parts), pagePreviewScope)
        : []);
      const lastChatSegment = segs.filter(seg => seg.cls === "chat" || seg.cls === "local").at(-1);
      segs.forEach((seg, si) => {
        const isLiveSegment = liveTurn?.group === g && seg.msgs.includes(liveTurn.pending);
        const segId = isLiveSegment ? `${groupRenderKey}:activity`
          : segs.length === 1 ? groupRenderKey : `${groupRenderKey}:s${si}`;
        const m0 = seg.msgs[0];
        const segText = seg.msgs
          .flatMap(m => m.parts.filter(p => p.type === "text").map(p => readableGroupPart(g, p)))
          .join("\n")
          .trim();
        if (seg.cls === "injected") {
          if (!segText) return;
          const head = segText.replace(/\s+/g, " ").trim();
          entries.push({
            id: segId,
            role: "user",
            kind: "injected",
            html: toSanitizedMarkdownHtml(segText, true),
            images: [],
            footer: "",
            injectedHead: head.length > 96 ? `${head.slice(0, 96)}…` : head,
          });
          return;
        }
        if (seg.cls === "error") {
          if (!segText && !m0.errPrefix) return;
          const error = chatErrorPresentation(m0, segText, t);
          const activity = footerActivityFor(g, m0);
          const recovery = renderErrorRecovery(g, m0, { footerActivityFor, activityByOwner });
          entries.push({
            id: segId,
            role: String(m0.role),
            kind: "error",
            unreadStart: m0.actionId === unreadAnchor?.messageId,
            html: "",
            images: [],
            footer: "",
            errorText: error.text,
            errorRaw: error.original,
            errorRepeat: m0.repeat,
            recovery,
            onRetry: recovery || m0.automation === "cron" || m0.errorCode?.startsWith("PRODUCT_COMPACTION_") ? undefined : () => retryErrorGroup(g),
            onCompact: !recovery && offersCompactContext(m0) ? compactContext : undefined,
            onCopy: error.text ? () => copyText(error.text) : undefined,
            onQuote: segText ? () => quoteGroup(g) : undefined,
            onOpenActivity: activity && !activity.live ? () => openTimelineModal(activity) : undefined,
            onDelete: g.msgs.some((m) => m.actionId) ? () => deleteGroup(g) : undefined,
            onCtx: (e) => openMenu(e, g, error.text),
          });
          return;
        }
        // chat / local：assistant 的 MEDIA:<path/url> 指令行 → 图片（与普通模式同一解析）
        const media = g.role === "assistant" && seg.cls === "chat" ? extractAgentMedia(segText, imageContext) : { text: segText, srcs: [] as string[] };
        const segImages = seg.msgs.flatMap(m => m.images ?? []);
        const segFiles = seg.msgs.flatMap(m => m.files ?? []);
        const imageMedia = seg.msgs.flatMap(m => (m.images ?? []).map((src, index) => messageImage(m, src, index)));
        const fileMedia = seg.msgs.flatMap(m => (m.files ?? []).map(file => messageFile(m, file)));
        const segmentMedia = [...imageMedia, ...fileMedia];
        const prompts = seg.msgs.flatMap((m) =>
          m.parts.filter((p) => p.type === "prompt" && p.promptEntry).map((p) => p.promptEntry as ChatPromptEntry),
        );
        const liveMessage = seg.msgs.find(message => message.pending);
        const activity = seg.cls === "chat" ? footerActivityFor(g, seg.msgs[seg.msgs.length - 1]) : undefined;
        const reportTaskId = seg.cls === "chat" ? seg.msgs[0].backgroundReport?.taskId : undefined;
        const proactiveNoticeId = seg.cls === "chat" ? seg.msgs[0].proactiveNoticeId : undefined;
        const awaitingPrompt = chatPromptAttentionOf(prompts);
        const pendingTail = liveMessage?.parts.filter((part) => part.type !== "prompt").at(-1);
        const loadingReply = !livePreview && !awaitingPrompt && pendingTail?.type === "text" && !pendingTail.text?.trim();
        const standaloneBubbles = isLiveSegment && livePreview ? [] : seg.msgs.flatMap((message, index) => {
          const preview = renderActivityBubble(standaloneActivityFor(message), openTimelineModal);
          return preview ? [<Fragment key={message.actionId ?? index}>{preview}</Fragment>] : [];
        });
        const activityBubble = standaloneBubbles.length ? standaloneBubbles : null;
        const hasId = g.msgs.some((m) => m.actionId);
        const textParts = seg.msgs.flatMap(m => m.parts.flatMap((p, pi) => p.type === "text" && p.text?.trim()
          ? [{ m, p, pi }] : []));
        const singlePart = textParts.length === 1 ? textParts[0] : undefined;
        const quotedParts = new Map(textParts.flatMap(({ p }) => {
          const quote = g.role === "user" ? parseQuoteFromText(annotationsByPart.get(p)?.body ?? p.text!) : null;
          return quote ? [[p, quote] as const] : [];
        }));
        const richContent = textParts.length > 1 || quotedParts.size > 0
          || textParts.some(({ p }) => annotationsByPart.has(p) || replyByPart.has(p))
          || textParts.some(({ p }) => p.inspirationCitations?.length)
          || seg.msgs.some(m => m.parts.some(p => p.type === "page_artifact"));
        entries.push({
          id: segId,
          excerptSource: singlePart && seg.cls === "chat" ? messageExcerptSource(activeKey, singlePart.m, singlePart.p, singlePart.pi) : undefined,
          role: String(g.role),
          kind: seg.cls === "local" ? "local" : "chat",
          replyInLatestTurn: seg.msgs.some(message => latestReplyMessages.has(message)),
          unreadStart: seg.msgs.some(m => m.actionId === unreadAnchor?.messageId),
          loadingReply,
          hideLiveStatus: (isLiveSegment && !!livePreview) || liveMessage?.finalReplyStreaming,
          liveActivity: isLiveSegment ? liveBubble : undefined,
          activityBubble,
          html: !richContent && media.text.trim() ? toSanitizedMarkdownHtml(media.text, true, imageContext,
            g.role === "assistant" && seg.cls === "chat" ? activeLegacyHtmlPolicy : "source") : "",
          publishedFileParts: g.role === "assistant" && seg.cls === "chat" && !liveMessage && hasMediaLinkCandidate(segText)
            ? [segText] : undefined,
          images: [...segImages, ...media.srcs],
          files: segFiles.length ? segFiles : undefined,
          connectorSelectionLabel: seg.msgs.some(m => m.connectorSelection?.length)
            ? `${t("chat.connectorChosen")} · ${seg.msgs.flatMap(m =>
              m.connectorSelectionSnapshot?.map(item => `${item.service} · ${item.label}`) ?? []).join("、")
                || seg.msgs.flatMap(m => m.connectorSelection ?? []).length}`
            : seg.msgs.some(m => m.legacyPluginSelection?.length) ? t("chat.legacyPluginChosen") : undefined,
          connectorSelectionHint: seg.msgs.some(m => m.legacyPluginSelection?.length) ? t("chat.legacyPluginChosenHint") : t("chat.connectorChosenHint"),
          footer: "",
          content: richContent
            ? seg.msgs.flatMap(m => [
              ...keyedChatChildren(m, "part", m.parts).flatMap(({ item: p, key }, pi) => {
                if (p.type !== "text" || !p.text) return [];
                const quoted = quotedParts.get(p);
                const sentNotes = annotationsByPart.get(p)?.notes;
                const body = quoted ? quoted.body : g.role === "assistant" ? extractAgentMedia(p.text, imageContext).text : annotationsByPart.get(p)?.body ?? p.text;
                return [<Fragment key={key}>
                  {quoted && <QuotedMessageRefs message={m} quotes={quoted.quotes} jumpToQuoted={jumpToQuoted} />}
                  {(body.trim() || sentNotes?.length) && <ChatMarkdown text={body} sentNotes={sentNotes} replyNotes={replyByPart.get(p)}
                    inspirationSources={p.inspirationCitations}
                    excerptSource={messageExcerptSource(activeKey, m, p, pi)} streamingCursor={m.pending && !awaitingPrompt && isPendingTailPart(m.parts, pi)}
                    htmlArtifactPolicy={g.role === "assistant" ? activeLegacyHtmlPolicy : "source"} className="chat-md" />}
                </Fragment>];
              }),
              renderGroupContinuation(m),
            ]) : undefined,
          pageCards: seg === lastChatSegment ? pageCards : undefined,
          pending: (!!liveMessage && !awaitingPrompt && !loadingReply) || undefined,
          prompts: prompts.length ? prompts : undefined,
          // 悬浮操作/右键：无参闭包捕获 Group，动作与普通模式同一套 handler
          onCopy: segText || segmentMedia.length ? () => copyText(segText, segmentMedia) : undefined,
          onQuote: segText || segmentMedia.length ? () => quoteGroup(g) : undefined,
          onOpenActivity: !proactiveNoticeId && !reportTaskId && activity && !activity.live ? () => openTimelineModal(activity) : undefined,
          watchDetails: seg.cls === "chat" ? seg.msgs[0].watchDetails : undefined,
          onOpenTaskDetails: reportTaskId ? () => openTaskDetails(reportTaskId) : undefined,
          onPin: MESSAGE_PINNING_ENABLED && hasId ? () => pinGroup(g) : undefined,
          pinned: MESSAGE_PINNING_ENABLED && hasId ? g.msgs.some((m) => m.actionId && pinnedIds.has(m.actionId)) : undefined,
          onDelete: hasId ? () => deleteGroup(g) : undefined,
          onCtx: (e) => openMenu(e, g, segText, undefined, segmentMedia, seg.msgs.length === 1 ? seg.msgs[0] : undefined),
          onAttachmentContextMenu: (e, kind, index) => {
            const item = (kind === "image" ? imageMedia : fileMedia)[index];
            if (item) openMenu(e, g, segText, item);
          },
        });
      });
      // 空段（纯 thinking/工具轮次）不保留；审批卡在正文之前到达时靠 prompts 保住 pending 段
      const kept = entries.filter((e) =>
        e.kind !== "chat" && e.kind !== "local"
          ? true
          : !!e.activityBubble || !!e.liveActivity || !!e.loadingReply || !!e.html || e.content?.some(Boolean) || !!e.pageCards?.length
            || e.images.length > 0 || (e.files?.length ?? 0) > 0 || (e.prompts?.length ?? 0) > 0,
      );
      const backgroundCards = g.msgs.flatMap(renderBackgroundTasks);
      if (kept.length && (footer || footerModel || backgroundCards.length)) {
        kept[kept.length - 1] = { ...kept[kept.length - 1], footer, footerModel, backgroundCards };
      }
      out.push(...kept);
    }
    return out;
  }, [immersive, keyedThreadGroups, latestReplyMessages, messages, unreadAnchor, pinnedIds, t, imageContext, activeLegacyHtmlPolicy, activeBackend, activeKey, activeBackendDescriptor?.surfaces.agentHarness, usesRuntimeModelPicker, nativeModelSelectionDisabled, activityByOwner, activityFooterGroups, pendingActivityOwners, liveTurn, subagentRevision, subagentActivity, runWaitBySession, renderGroupContinuation, renderBackgroundTasks, openTaskDetails]);
  // 沉浸模式的 agent 状态相位（背景媒体层 + 轻量状态行共用）。判据全部是「事件到没到」，
  // 零后端特判（铁律 1）：OpenClaw 不发 thinking/prompt 事件 → 对应相位自然不出现，由
  // 素材回退链兜退化。这是未滞回的原始相位——防抖/最短展示在 ImmersiveBackdrop 内做
  // （状态行要跟手，背景要稳，两边取用不同）。
  const immersivePhase = useMemo((): ImmersivePhase => {
    if (!active) return "offline";
    const backend = backendOfSession(active.key);
    if (!connected) return "offline";
    if (connectedBackends != null && !connectedBackends.has(backend)) {
      return "offline";
    }
    const last = messages[messages.length - 1];
    if (last?.pending) {
      const parts = last.parts;
      if (parts.some((p: any) => p.type === "prompt")) return "waiting"; // 阻塞等审批/澄清/sudo/密钥
      if (parts.some((p: any) => p.type === "toolCall")) return "tool"; // 有未完成的工具调用
      if (parts.some((p: any) => p.type === "text" && !!p.text?.trim())) return "responding";
      if (parts.some((p: any) => p.type === "thinking" && !!p.text?.trim())) return "thinking";
      return "waiting"; // 已发出、事件还没到
    }
    if (sending) return "waiting";
    if (last && !last.notice && (last.role === "system" || isErrorTurn(last))) return "error";
    return "idle";
  }, [active, connected, connectedBackends, startingBackends, messages, sending]);
  // 轻量状态行的原料：末尾 pending 泡 parts 里的工具/思考流。liveToolsRef/
  // pendingThinkingRef 的每次变更都经 applyToolStream 回流进 messages，这里纯派生、
  // 零新订阅。没有过程信息（OpenClaw 首包前）返回 null。
  const immersiveLive = useMemo((): ImmersiveLiveStatus | null => {
    if (activeKey && activeRunInFlight && runWaitBySession[activeKey]) {
      const wait = runWaitBySession[activeKey];
      if (wait.kind === "queued" && !chatRunWaitActivity(wait)) return null;
      return { tools: [], wait };
    }
    const last = messages[messages.length - 1];
    if (!last?.pending) return null;
    const tools: ImmersiveLiveTool[] = stepsFromParts(last.parts, { live: true }).filter(step => step.kind === "tool").map(step => ({
      name: step.toolName || "", title: toolActivityTitle(step.toolName, step.args, t),
      done: step.status !== "running", isError: step.isError, durationS: step.durationS,
    }));
    let thinkingText = "";
    for (const p of last.parts) {
      if (p.type === "thinking" && p.text?.trim()) thinkingText = p.text;
    }
    if (!tools.length && !thinkingText) return null;
    return { tools, thinkingText: thinkingText || undefined };
  }, [messages, activeKey, activeRunInFlight, runWaitBySession, t]);
  // Loaded pinned messages, in thread order, for the single-line pin carousel. Pins to
  // not-yet-loaded (very old) messages simply don't appear until scrolled into range.
  const pinnedList = useMemo(
    () =>
      groups
        .map((g: any) => {
          const id = g.msgs.find((m: any) => m.actionId && pinnedIds.has(m.actionId))?.actionId;
          return id ? { id, text: groupSnippet(g) } : null;
        })
        .filter((x: any): x is { id: string; text: string } => !!x),
    [groups, pinnedIds],
  );

  // Session/runtime catalogs carry the supported levels. Only OpenClaw's
  // legacy defaults use its gateway vocabulary and cached xhigh probe.
  const activeModelInfo = useMemo(
    () => usesRuntimeModelPicker ? displayedRuntimeModel : selectableModels.find((m: any) => m.id === (active?.model ?? inheritedRuntimeDefault?.id)
      && (!active?.modelProvider || m.provider === active.modelProvider || m.acpProviderRef === active.modelProvider)),
    [usesRuntimeModelPicker, displayedRuntimeModel, active?.model, active?.modelProvider, inheritedRuntimeDefault?.id, selectableModels],
  );
  const activeLegacyThinking = !!activeKey && usesLegacyThinkingDefaults(chatBackendDescriptors, backendOfSession(activeKey));
  const activeThinkingOptions = usesRuntimeModelPicker ? activeModelInfo?.thinkingOptions : active?.thinkingOptions ?? activeModelInfo?.thinkingOptions;
  const activeThinkingDefault = usesRuntimeModelPicker ? activeModelInfo?.thinkingDefault : active?.thinkingDefault ?? activeModelInfo?.thinkingDefault;
  const activeIsReasoning = activeModelInfo?.reasoning === true;
  const activeFastCapable = activeModelInfo?.fast === true
    || (activeLegacyThinking && activeModelInfo?.fast === undefined && activeIsReasoning);
  const xhighKey = active?.model
    ? `${active.modelProvider || activeModelInfo?.provider || ""}:${active.model}`
    : "";
  const xhighSupported = xhighKey ? xhighOk[xhighKey] === true : false;
  const thinkingLevels = activeThinkingOptions ?? (activeLegacyThinking && activeThinkingDefault
    ? ["off", "minimal", "low", "medium", "high", ...(xhighSupported ? ["xhigh"] : []), "adaptive"] : []);
  const thinkingLevel = runtimeModels.pendingThinking ?? active?.thinkingLevel;
  const effortControl = active && (thinkingLevels.length > 0 || activeFastCapable) ? {
    levels: thinkingLevels,
    value: thinkingLevel && thinkingLevels.includes(thinkingLevel) ? thinkingLevel : "",
    defaultValue: activeThinkingDefault,
    defaultLabel: t("chat.defaultLevel"),
    levelLabel: thinkLabel,
    fastCapable: !!activeFastCapable,
    fastOn: !!(active.fastMode ?? fastByKey[active.key]),
    disabled: !connected,
    onChangeThinking: (level: string) => {
      const key = active.key;
      if (!usesRuntimeModelPicker) {
        void patchSession({ thinkingLevel: level || null }, t("chat.labelThinking"), { key });
        return;
      }
      void runtimeModels.selectSetting({ kind: "thinking", level }, (reportError: any) =>
        patchSession({ thinkingLevel: level || null }, t("chat.labelThinking"), { key, quiet: true, reportError }));
    },
    onChangeFast: (next: boolean) => {
      const key = active.key;
      const previous = sessionsRef.current.find((row: any) => row.key === key)?.fastMode ?? fastByKey[key] ?? false;
      if (next === previous) return;
      const save = async (reportError?: () => boolean) => {
        const saved = await patchSession({ fastMode: next }, "fast", { key, reportError });
        if (saved) setFastByKey((values: any) => ({ ...values, [key]: next }));
        return saved;
      };
      if (usesRuntimeModelPicker) void runtimeModels.selectSetting({ kind: "fast" }, save);
      else void save();
    },
  } : null;
  const effortControlKey = JSON.stringify([active?.key, displayBindingId,
    activeModelInfo?.id ?? active?.model, displayModelProviderRef ?? active?.modelProvider,
    thinkingLevels]);

  // Learn xhigh support for legacy-thinking reasoning models once, then cache it.
  useEffect(() => {
    if (!activeLegacyThinking || !activeIsReasoning || !xhighKey || xhighKey in xhighOk) return;
    const cached = readXHighCache(xhighKey);
    if (cached !== undefined) {
      setXhighOk((m: any) => ({ ...m, [xhighKey]: cached }));
      return;
    }
    const key = active?.key;
    if (!key) return;
    const priorLevel = active?.thinkingLevel ?? null;
    let cancelled = false;
    void (async () => {
      try {
        const supported = await probeXHigh(send, key, priorLevel);
        if (cancelled) return;
        writeXHighCache(xhighKey, supported);
        setXhighOk((m: any) => ({ ...m, [xhighKey]: supported }));
      } catch {
        // transient (network / unrelated error) → leave unknown, retry on next focus
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeLegacyThinking, activeIsReasoning, xhighKey, xhighOk, send, active?.key, active?.thinkingLevel]);

  return {
    activityByOwner,
    activityFooterGroups,
    pendingActivityOwners,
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
  };
}
