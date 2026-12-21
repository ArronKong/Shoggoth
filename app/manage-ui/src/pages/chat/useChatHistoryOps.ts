// Extracted useChatHistoryOps domain hook from ChatPageApp.
import { useCallback,useEffect,useLayoutEffect,useRef,type KeyboardEvent as ReactKeyboardEvent,type WheelEvent } from "react";
import { useNavigate } from "react-router-dom";
import { installHtmlArtifacts,setSendPromptHandler,setHtmlArtifactScope } from "../../lib/htmlArtifacts";
import {
keyedChatMessages
} from "../../lib/chatRuntime";
import {
sessionReadAt,anchorUnreadMessage
} from "../../lib/chatUnread";
import { isVisibleSession } from "../../lib/sessionKind";
import { consumeCronChatHandoff } from "../../lib/cronChatHandoff";
import { openChatSessionLink } from "../../lib/chatSessionNavigation";
import {
supportsAuthoritativeOperationRecovery,supportsSessionArchive,usesAgentModelCatalog
} from "./chatCapabilities";
import type {
BackendStatus
} from "../../types";
import {
getGroupChat,getModelCatalog
} from "../../api/client";
import {
readModelCatalog,
revalidateModelCatalog,
subscribeModelCatalog,
} from "../../model-catalog-store";
import { createModelCatalogRefresh } from "../chat-model-refresh";


import {
SessionRow,agentOf,readPendingTrackedSends,chatHistoryWindow,
chatHistoryPageStart,
rawHistoryId,shouldRefreshChatAvatars,isUnreadReply,latestUserIndex,isTurnReply
} from "./chatMessageModel";
import type { ChatMsg } from "./chatMessageModel";


export interface UseChatHistoryOpsParams {
  threadRef: React.RefObject<HTMLDivElement | null>;
  prependAnchorRef: any;
  earlierHistoryRef: any;
  activeKeyRef: any;
  unreadLandingRef: any;
  capturePrependAnchor: any;
  setHistoryBoundaryKey: any;
  setEarlierHistory: any;
  historyPager: any;
  prepareHistoryMessages: any;
  historyControllerRef: any;
  cancelInitialScroll: any;
  atBottomRef: any;
  replyScroll: any;
  clearArchiveForSource: any;
  commitCanonicalHistory: any;
  archivePrefixRef: any;
  messagesRef: any;
  setMessages: any;
  searchJumpInActiveSession: any;
  historyLoaded: any;
  activeKey: any;
  unreadLoading: any;
  settledKeyRef: any;
  historyVisible: any;
  messages: ChatMsg[];
  scrollThreadToBottom: any;
  unreadState: any;
  hiddenIds: any;
  unreadReady: any;
  earlierHistory: any;
  setUnreadAnchor: any;
  unreadScrollCleanupRef: any;
  initialScrollFrameRef: any;
  lastScrolledSendSeqRef: any;
  sendSeq: any;
  followNewContent: any;
  runWaitBySession: any;
  historyLoadedRef: any;
  chatBackendDescriptorsRef: any;
  backendOfSession: any;
  archiveLoadingRef: any;
  archive: any;
  archiveGenerationRef: any;
  immersive: any;
  updateJumpVisibility: any;
  stoppedScrollKeyRef: any;
  searchHistoryWindowKeyRef: any;
  setShowJump: any;
  setArchive: any;
  loadHistory: any;
  connectedOnceBackendsRef: any;
  setBackendStatuses: any;
  setStartingBackends: any;
  setRecoveryBackends: any;
  setReadyAgentIds: any;
  refreshStatusRef: any;
  chatBackendScopeKey: any;
  chatHistoryController: any;
  readyAgentIds: any;
  connectedBackends: any;
  recoveryBackends: any;
  observedRecoveryBackendsRef: any;
  verifyTrackedSendRef: any;
  sendControllerRef: any;
  sendChatMessageRef: any;
  chatBackendDescriptors: any;
  activeModelsBackend: any;
  usesRuntimeModelPicker: any;
  setModelsError: any;
  agentModelCatalog: any;
  refreshActiveModelsRef: any;
  modelsBackendRef: any;
  setModels: any;
  setModelsLoading: any;
  activeModelsAgentId: any;
  connected: any;
  sessionsRef: any;
  setOpenGroup: any;
  pendingSearchJumpKeyRef: any;
  searchJumpTokenRef: any;
  searchJumpRequestTokenRef: any;
  setPendingSearchJump: any;
  inFlightRef: any;
  routerLocation: any;
  activeGroupIdRef: any;
  groupChatEnabled: any;
  appToast: any;
  t: any;
  setImmersive: any;
  setSessionBoardViewMode: any;
  setPinnedOnly: any;
  refreshGroupChats: any;
  setAvatarVersion: any;
  wsRef: any;
  setQuote: any;
  composerRef: any;
  setError: any;
  fetchAllSessions: any;
  backendOfKnownAgent: any;
  archivePagesRef: any;
  ensureSessionRow: any;
  refreshSessions: any;
  visibleInView: any;
  setInput: any;
}

export function useChatHistoryOps(params: UseChatHistoryOpsParams) {
  const {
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
    setSessionBoardViewMode,
    setPinnedOnly,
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
  } = params;

  const loadEarlierHistory = useCallback(async () => {
    const state = earlierHistoryRef.current;
    const key = activeKeyRef.current;
    if (!key || state.key !== key || !state.cursor || state.loading) return;
    const preserveAnchor = unreadLandingRef.current?.pending ? undefined : capturePrependAnchor();
    setHistoryBoundaryKey(null);
    const loading = { ...state, loading: true, error: false };
    earlierHistoryRef.current = loading; setEarlierHistory(loading);
    const previous = historyPager.current;
    let raw: unknown[] | undefined;
    try {
      raw = await historyPager.earlier(key);
      if (!raw) return;
      const anchor = previous?.messages[0];
      const sameSource = previous?.sourceId === historyPager.sourceOf(raw);
      const anchorId = sameSource && anchor ? rawHistoryId(anchor) : undefined;
      const index = anchorId === undefined ? -1 : raw.findIndex(message => rawHistoryId(message) === anchorId);
      const prepared = await prepareHistoryMessages(key, index >= 0 ? raw.slice(0, index) : raw);
      const provisional = historyPager.isProvisional(raw);
      if (activeKeyRef.current !== key || earlierHistoryRef.current !== loading || !historyPager.commit(raw)) return;
      if (provisional) historyControllerRef.current?.markNeedsRevalidate(key);
      if (!unreadLandingRef.current?.pending) {
        preserveAnchor?.();
        cancelInitialScroll(); atBottomRef.current = false; replyScroll.pause();
      }
      if (!sameSource) clearArchiveForSource(key);
      if (index < 0) commitCanonicalHistory(key, prepared);
      else {
        // Prepend only: preserve prompts, deltas and optimistic user bubbles
        // that arrived while the older page was being fetched/prepared.
        const at = archivePrefixRef.current.key === key ? archivePrefixRef.current.msgs.length : 0;
        const current = messagesRef.current;
        const visible = [...current.slice(0, at), ...prepared, ...current.slice(at)];
        messagesRef.current = visible; setMessages(visible);
      }
      const next = { key, cursor: historyPager.hasMore ? historyPager.current!.token : null, loading: false, error: false };
      earlierHistoryRef.current = next; setEarlierHistory(next);
    } catch {
      if (activeKeyRef.current === key && earlierHistoryRef.current === loading) {
        const failed = { ...state, loading: false, error: true };
        earlierHistoryRef.current = failed; setEarlierHistory(failed);
      }
    } finally {
      if (raw) historyPager.release(raw);
      if (earlierHistoryRef.current === loading) {
        const settled = { ...state, loading: false };
        earlierHistoryRef.current = settled; setEarlierHistory(settled);
      }
    }
  }, [cancelInitialScroll, capturePrependAnchor, clearArchiveForSource, commitCanonicalHistory, historyPager, prepareHistoryMessages, replyScroll]);

  useLayoutEffect(() => {
    if (searchJumpInActiveSession && historyLoaded) return;
    const el = threadRef.current;
    const landing = unreadLandingRef.current;
    if (landing?.key === activeKey && landing.pending) {
      // Show the recent messages while the authoritative unread position loads.
      if (!historyLoaded || unreadLoading) {
        if (settledKeyRef.current !== activeKey && historyVisible && messages.length) {
          settledKeyRef.current = activeKey;
          scrollThreadToBottom();
        }
        return;
      }
      if (!landing.confirmed) {
        landing.after = sessionReadAt(unreadState, activeKey);
        landing.confirmed = true;
      }
      const replies = keyedChatMessages(messages).filter(({ item, key }) =>
        isUnreadReply(activeKey, item) && !hiddenIds.has(item.id || `local:${key}`));
      // A missing read-state service must not block the transcript's initial
      // scroll or invent an unread boundary from the browser cache.
      const first = unreadReady ? replies.find(({ item }) => (item.ts ?? 0) > landing.after) : undefined;
      const boundaryLoaded = replies.some(({ item }) => (item.ts ?? 0) <= landing.after);
      if (first && !boundaryLoaded && earlierHistory.key === activeKey && earlierHistory.cursor) {
        if (!earlierHistory.loading && !earlierHistory.error) void loadEarlierHistory();
        return;
      }
      // If the local reply finished while away, its opening is already the
      // reading target. Preserve the unread landing for earlier conversations.
      const userIndex = sendSeq && first ? latestUserIndex(messages) : -1;
      const unreadInReply = first && isTurnReply(first.item) && userIndex >= 0 && messages.indexOf(first.item) > userIndex;
      const id = first && !unreadInReply ? first.item.id || `local:${first.key}` : null;
      landing.pending = false;
      setUnreadAnchor({ key: activeKey, messageId: id, pending: false });
      if (id) {
        cancelInitialScroll();
        atBottomRef.current = false;
        replyScroll.reset();
        settledKeyRef.current = activeKey;
        const owner = el?.querySelector(`[data-chat-message-id="${CSS.escape(id)}"]`);
        const node = owner?.querySelector<HTMLElement>(".chat-bubble, .chat-att-row");
        if (el && node) unreadScrollCleanupRef.current = anchorUnreadMessage(el, node);
        return;
      }
    }
    // Archive prepend: older messages were inserted ABOVE, so hold the previously
    // visible bubble in place. Total height is not a reliable anchor when
    // offscreen bubbles have estimated sizes or native scroll anchoring ran.
    if (prependAnchorRef.current != null && el) {
      cancelInitialScroll();
      const anchor = prependAnchorRef.current;
      prependAnchorRef.current = null;
      // Prepending the same role can rebuild the first group. Recover its
      // message by stable key instead of measuring the detached old node.
      const node = anchor.node?.isConnected ? anchor.node : anchor.messageKey
        ? el.querySelector(`[data-message-key="${CSS.escape(anchor.messageKey)}"]`)
          ?.querySelectorAll<HTMLElement>(".chat-bubble")[anchor.bubbleIndex ?? 0]
        : undefined;
      if (node && anchor.top != null) {
        const top = anchor.top;
        const restore = () => {
          const offset = node.getBoundingClientRect().top - top;
          if (Math.abs(offset) > 1) el.scrollTop += offset;
          return Math.abs(offset) <= 1;
        };
        restore();
        let attempts = 0;
        let stableFrames = 0;
        const settle = () => {
          initialScrollFrameRef.current = null;
          if (activeKeyRef.current !== activeKey || !node.isConnected || !el.clientHeight) return;
          stableFrames = restore() ? stableFrames + 1 : 0;
          if (++attempts < 8 && stableFrames < 2) initialScrollFrameRef.current = requestAnimationFrame(settle);
        };
        initialScrollFrameRef.current = requestAnimationFrame(settle);
      } else {
        el.scrollTop += el.scrollHeight - anchor.height;
      }
      return;
    }
    const initialLoad = settledKeyRef.current !== activeKey;
    if (initialLoad && messages.length > 0) settledKeyRef.current = activeKey;
    const sent = sendSeq > 0 && lastScrolledSendSeqRef.current !== sendSeq;
    lastScrolledSendSeqRef.current = sendSeq;
    if (sent) replyScroll.start();
    if (initialLoad || sent) {
      scrollThreadToBottom();
    } else {
      followNewContent();
    }
  }, [messages, sendSeq, activeKey, historyLoaded, historyVisible, unreadReady, unreadLoading, unreadState.installationId, earlierHistory, hiddenIds, loadEarlierHistory, cancelInitialScroll, scrollThreadToBottom, followNewContent, replyScroll, runWaitBySession, searchJumpInActiveSession]);

  const maybeLoadArchive = () => {
    const key = activeKeyRef.current;
    if (!key || !historyLoadedRef.current || !supportsSessionArchive(chatBackendDescriptorsRef.current, backendOfSession(key)) || archiveLoadingRef.current) return false;
    if (archive.key === key && archive.status !== "idle" && archive.status !== "error"
      && !(archive.status === "loaded" && archive.hasMore)) return false;
    archiveLoadingRef.current = true;
    const generation = archiveGenerationRef.current;
    void loadArchive().finally(() => {
      if (generation === archiveGenerationRef.current) archiveLoadingRef.current = false;
    });
    return true;
  };

  const onThreadScroll = () => {
    const el = threadRef.current;
    if (!el) return;
    if (!immersive && el.scrollTop > 1) setHistoryBoundaryKey(null);
    if (initialScrollFrameRef.current == null) atBottomRef.current = replyScroll.onScroll(el);
    updateJumpVisibility();
  };
  // A short thread can already be at the top when opened, with no room to scroll.
  // Use the input itself to distinguish browsing from a layout or navigation scroll.
  const onThreadHistoryInput = (
    event: WheelEvent<HTMLDivElement> | ReactKeyboardEvent<HTMLDivElement>,
    captureAnchor?: () => void,
    onScrollIntent?: (upward: boolean) => void,
  ) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    let upward: boolean;
    if ("deltaY" in event) {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      upward = event.deltaY < 0;
    } else {
      if (event.target !== event.currentTarget) return;
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) upward = true;
      else if (["ArrowDown", "PageDown", "End"].includes(event.key)) upward = false;
      else return;
    }
    if (onScrollIntent) onScrollIntent(upward);
    else if (replyScroll.cancelForScroll(upward)) atBottomRef.current = false;
    cancelInitialScroll();
    stoppedScrollKeyRef.current = null;
    const { scrollTop } = event.currentTarget;
    if (!upward || scrollTop >= 60) {
      setHistoryBoundaryKey(null);
      return;
    }
    const key = activeKeyRef.current;
    const earlier = earlierHistoryRef.current;
    if (!key || !historyLoadedRef.current || searchHistoryWindowKeyRef.current === key || earlier.key !== key || earlier.loading) return;
    if (earlier.cursor) {
      captureAnchor?.();
      void loadEarlierHistory();
      return;
    }
    setHistoryBoundaryKey(scrollTop <= 1 ? key : null);
    if (maybeLoadArchive()) captureAnchor?.();
  };
  const jumpToLatest = () => {
    setHistoryBoundaryKey(null);
    cancelInitialScroll();
    stoppedScrollKeyRef.current = null;
    replyScroll.reset();
    atBottomRef.current = true;
    setShowJump(false);
    const key = activeKeyRef.current;
    if (key && searchHistoryWindowKeyRef.current === key) {
      searchHistoryWindowKeyRef.current = null;
      settledKeyRef.current = null;
      setArchive({ key, status: "idle" });
      void loadHistory(key);
      return;
    }
    scrollThreadToBottom();
  };

  // Probe live backend connectivity (same /__api/status the 设置 page uses) so the
  // agent list can hide agents whose backend is offline — the list is built from
  // caches (localStorage sessions + the proxy's injected Hermes rows) that don't
  // notice a backend going away. Re-probe on mount + window refocus (catches a
  // gateway fixed/dropped while away). A failed probe keeps the prior set rather
  // than blanking the list.
  useEffect(() => {
    let cancelled = false;
    let statusSequence = 0;
    // A backend that is starting, busy or lost is re-probed every 3s for up to
    // 2 minutes, so its recovery shows at once; otherwise every 15s.
    let unsettledSince: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refreshStatus = async () => {
      if (timer !== null) clearTimeout(timer);
      const sequence = ++statusSequence;
      let settled = false;
      try {
        const r = await fetch("/__api/status", { signal: AbortSignal.timeout(10_000) });
        if (!r.ok) return;
        const d = await r.json();
        if (!Array.isArray(d?.backends)) return;
        const rows: (BackendStatus & { info: { busy?: boolean } })[] = d.backends;
        settled = rows.every((b) => !b?.id || b.disabled === true || (b.connected === true && b.info?.busy !== true && !b.info?.connectingAgentIds?.length));
        const starting = new Set(
          rows.filter((b) => !b?.connected && b?.info?.starting && b.id).map((b) => b.id as string),
        );
        const ready = new Set(rows.flatMap((b) => Array.isArray(b.info?.readyAgentIds) ? b.info.readyAgentIds : []));
        if (!cancelled && sequence === statusSequence) {
          for (const b of rows) {
            if (!b?.id) continue;
            if (b.disabled === true) connectedOnceBackendsRef.current.delete(b.id);
            else if (b.connected === true) connectedOnceBackendsRef.current.add(b.id);
          }
          setBackendStatuses(rows);
          setStartingBackends(starting);
          setRecoveryBackends((current: any) => {
            const next = new Set(current);
            for (const b of rows) {
              if (!b?.id) continue;
              if (!b.connected && b.info?.recoveryCode === "SERVICE_RECOVERY_REQUIRED") next.add(b.id);
              else if (b.connected === true || b.disabled === true) next.delete(b.id);
            }
            return next;
          });
          setReadyAgentIds(ready);
        }
      } catch {
        /* offline / fetch failed → keep prior set */
      } finally {
        // Only the newest response sets the cadence, including the first
        // probe and a readiness broadcast that overtook an older request.
        if (!cancelled && sequence === statusSequence) {
          if (settled) unsettledSince = null;
          else unsettledSince ??= Date.now();
          const fast = unsettledSince !== null && Date.now() - unsettledSince < 120_000;
          timer = setTimeout(() => { void refreshStatus(); }, fast ? 3000 : 15000);
        }
      }
    };
    void refreshStatus();
    // 后端就绪广播（agents.changed）要能就地复查状态，否则一个刚启动完的后端要
    // 等下一个 15s tick 才从 starting 转 connected——行可见但一直灰着。
    refreshStatusRef.current = refreshStatus;
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshStatus();
    };
    window.addEventListener("focus", refreshStatus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      refreshStatusRef.current = null;
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", refreshStatus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [chatBackendScopeKey]);

  useEffect(() => {
    void chatHistoryController.revalidateReady(readyAgentIds);
  }, [chatHistoryController, readyAgentIds]);

  useEffect(() => {
    if (!connectedBackends) return;
    void chatHistoryController.revalidateConnected(connectedBackends);
  }, [chatHistoryController, connectedBackends]);

  useEffect(() => {
    for (const backend of recoveryBackends) observedRecoveryBackendsRef.current.add(backend);
    for (const backend of connectedBackends ?? []) {
      if (!observedRecoveryBackendsRef.current.delete(backend)) continue;
      // A backend can recover while the proxy socket remains connected. Verify
      // only the original operations; never replay a prompt from this effect.
      for (const entry of readPendingTrackedSends().filter(item => item.backendId === backend)) {
        void verifyTrackedSendRef.current?.(entry.key);
      }
    }
  }, [connectedBackends, recoveryBackends]);

  const sendCanvasWidgetPrompt = useCallback((ownerSessionKey: string, text: string) => {
    if (activeKeyRef.current !== ownerSessionKey) return;
    sendControllerRef.current.widget(ownerSessionKey, () => {
      void sendChatMessageRef.current?.(text, [], false, text, false, null);
    });
  }, []);

  // Legacy previews retain their owning external session. Native HTML uses the
  // persistent isolated card host; a late old frame cannot target a new chat.
  useEffect(() => {
    installHtmlArtifacts();
    const key = activeKey;
    const descriptor = key ? chatBackendDescriptors.get(backendOfSession(key)) : undefined;
    const allowed = !!key && !!descriptor && descriptor.surfaces.agentHarness !== true;
    setHtmlArtifactScope(allowed ? key : null);
    setSendPromptHandler(allowed ? (text, scope) => {
      if (scope !== key || activeKeyRef.current !== key) return;
      const sendController = sendControllerRef.current;
      sendController.widget(key, () => { void sendChatMessageRef.current?.(text, [], false, text, false, null); });
    } : null);
    return () => { setSendPromptHandler(null); setHtmlArtifactScope(null); };
  }, [activeKey, chatBackendDescriptors]);

  // Delegated handler for the code-block copy buttons emitted by markdown.ts.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const btn = (e.target as HTMLElement)?.closest?.(".code-block-copy") as HTMLElement | null;
      if (!btn) return;
      const ta = document.createElement("textarea"); // un-escape the HTML-escaped data-code
      ta.innerHTML = btn.getAttribute("data-code") || "";
      navigator.clipboard?.writeText(ta.value).catch(() => {});
      btn.classList.add("copied");
      setTimeout(() => btn.classList.remove("copied"), 1500);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  // OpenClaw shares its configured Agent catalog with Agent settings/Inspiration.
  // 其它后端继续消费 backend-scoped revision store，保持既有模型目录与缓存语义。
  useEffect(() => {
    if (!activeModelsBackend || usesRuntimeModelPicker) return;
    const backend = activeModelsBackend;
    let active = true;
    setModelsError(false);

    if (usesAgentModelCatalog(chatBackendDescriptorsRef.current, backend)) {
      const refreshModels = agentModelCatalog.refresh;
      refreshActiveModelsRef.current = refreshModels;
      return () => {
        if (refreshActiveModelsRef.current === refreshModels) refreshActiveModelsRef.current = null;
      };
    }

    const cached = readModelCatalog(backend);
    if (modelsBackendRef.current !== backend) {
      setModels(cached?.models || []);
      modelsBackendRef.current = backend;
    }
    const hasVerified = !!cached && !cached.legacyPlaceholder;
    setModelsLoading(!hasVerified);
    const unsubscribe = subscribeModelCatalog(backend, (snapshot) => {
      if (!active || snapshot.backendId !== backend || snapshot.legacyPlaceholder) return;
      setModels(snapshot.models);
      setModelsLoading(false);
      setModelsError(false);
    });
    const refresh = createModelCatalogRefresh({
      load: async () => {
        const snapshot = await revalidateModelCatalog(
          backend,
          (knownRevision) => getModelCatalog(backend, knownRevision),
        );
        if (!active || snapshot.backendId !== backend || snapshot.legacyPlaceholder) return;
        setModels(snapshot.models);
      },
      onState: ({ loading, error }) => {
        if (!active) return;
        setModelsLoading(loading);
        setModelsError(error);
      },
    });
    const refreshModels = refresh.refresh;
    refreshActiveModelsRef.current = refreshModels;
    // 失败保留已有目录，显示可重试状态；冷启动失败只做两次自动重试。
    void refreshModels().catch(() => {});
    return () => {
      active = false;
      refresh.dispose();
      unsubscribe();
      if (refreshActiveModelsRef.current === refreshModels) refreshActiveModelsRef.current = null;
    };
  }, [activeModelsAgentId, activeModelsBackend, usesRuntimeModelPicker, connected, agentModelCatalog.refresh]);

  const sessionOpenIntentRef = useRef(0);
  const openingSessionRef = useRef<Promise<void> | null>(null);
  const openSession = useCallback((key: string) => {
    if (!visibleInView(sessionsRef.current.find((row: any) => row.key === key) || { key })) return Promise.resolve();
    sessionOpenIntentRef.current += 1;
    setOpenGroup((group: any) => group?.fromLink ? null : group);
    cancelInitialScroll();
    if (pendingSearchJumpKeyRef.current && pendingSearchJumpKeyRef.current !== key) {
      searchJumpTokenRef.current += 1;
      pendingSearchJumpKeyRef.current = null;
      searchJumpRequestTokenRef.current = null;
      setPendingSearchJump(null);
    }
    if (searchHistoryWindowKeyRef.current && searchHistoryWindowKeyRef.current !== key) {
      searchHistoryWindowKeyRef.current = null;
    }
    // Hermes 手动切换先保持旧线程稳定，等目标缓存读取完成后再一次性提交 active+messages。
    const opening = chatHistoryController.open(key);
    openingSessionRef.current = opening;
    const clearOpening = () => {
      if (openingSessionRef.current === opening) openingSessionRef.current = null;
    };
    void opening.then(() => {
      clearOpening();
      if (activeKeyRef.current === key && inFlightRef.current.has(key)) {
        setMessages((prev: any) =>
          prev.some((m: any) => m.pending)
            ? prev
            : [...prev, { role: "assistant", parts: [{ type: "text", text: "" }], pending: true }],
        );
      }
    }, clearOpening);
    return opening;
  }, [chatHistoryController, cancelInitialScroll, visibleInView]);

  // 会话深链 #/chat?session=<key>（工作板「打开会话」/官方 onOpenSession 语义）。
  // ChatPage 是保活常驻页（App.tsx 只挂一次且在 Router 内），react-router 的跳转走
  // History API 不触发 hashchange，所以用 useLocation 接路由变化；消费后立刻
  // replace 清掉查询串，避免刷新/回退重复触发。
  const openSessionDeepRef = useRef(openSession);
  openSessionDeepRef.current = openSession;
  const deepLinkDepsRef = useRef({ ensureSessionRow, refreshSessions });
  deepLinkDepsRef.current = { ensureSessionRow, refreshSessions };
  const handledSessionLocationRef = useRef<string | null>(null);
  const routerNavigate = useNavigate();
  useEffect(() => {
    if (routerLocation.pathname !== "/chat") return;
    const query = new URLSearchParams(routerLocation.search);
    const groupId = query.get("group");
    const ownerScope = query.get("ownerScope");
    if (!groupId || !ownerScope) return;
    let cancelled = false;
    const openIntent = sessionOpenIntentRef.current;
    const previousGroup = activeGroupIdRef.current;
    const finish = (view: Awaited<ReturnType<typeof getGroupChat>> | null) => {
      if (cancelled) return;
      routerNavigate("/chat", { replace: true });
      if (sessionOpenIntentRef.current !== openIntent || activeGroupIdRef.current !== previousGroup) return;
      if (!groupChatEnabled || view?.group?.id !== groupId || view.ownerScope !== ownerScope
        || view.group.status === "deleting") {
        appToast.error(t("chat.originalGroupUnavailable"));
        return;
      }
      setImmersive(false);
      // Background restoration of a private session cannot displace a group link.
      setOpenGroup({ groupId, activeKey: activeKeyRef.current, searchTarget: { ownerScope }, fromLink: true });
      void refreshGroupChats();
    };
    void getGroupChat(groupId).then(finish, () => finish(null));
    return () => { cancelled = true; };
  }, [routerLocation, routerNavigate, groupChatEnabled, refreshGroupChats, appToast, t]);
  const previousChatPath = useRef<string | null>(null);
  useEffect(() => {
    const prev = previousChatPath.current;
    previousChatPath.current = routerLocation.pathname;
    // Initial mount ("/" -> "/chat" redirect) stays on Chat: do not bust every
    // avatar cache or fire a duplicate sessions.list right after WS open.
    const enteredFromOtherRoute = prev !== null && !shouldRefreshChatAvatars(prev);
    if (!enteredFromOtherRoute || !shouldRefreshChatAvatars(routerLocation.pathname)) return;
    setAvatarVersion(Date.now());
    // ChatPage is kept alive while management routes unmount. Re-entering Chat
    // after an Agent rename needs fresh names. A session link already requests
    // the roster once, and consuming its query stays on the same page.
    const opensSession = routerLocation.pathname === "/chat" && new URLSearchParams(routerLocation.search).get("session");
    if (!opensSession && wsRef.current?.readyState === WebSocket.OPEN) {
      void deepLinkDepsRef.current.refreshSessions().catch(() => {});
    }
  }, [routerLocation.pathname, routerLocation.search]);
  useEffect(() => {
    if (routerLocation.pathname !== "/chat") return;
    const params = new URLSearchParams(routerLocation.search);
    const key = params.get("session");
    const rawDeepLinkBackend = params.get("backend")?.trim() || "";
    const deepLinkBackend = rawDeepLinkBackend;
    if (!key) return;
    const nativeSessionLink = supportsAuthoritativeOperationRecovery(chatBackendDescriptorsRef.current, deepLinkBackend || backendOfSession(key));
    if (nativeSessionLink && !connected) return;
    // StrictMode 会重放同一 location 的 effect；ref 在首次执行中同步落闸，避免第二次
    // openSession 清掉刚设置的 quote。新导航即便 URL 相同也有新的 location.key。
    const locationIdentity = `${routerLocation.key}:${routerLocation.search}`;
    if (handledSessionLocationRef.current === locationIdentity) return;
    handledSessionLocationRef.current = locationIdentity;
    const htmlDraft = routerLocation.state?.htmlPageDraft;
    const draftText = htmlDraft?.scope === key && htmlDraft.backend === deepLinkBackend && typeof htmlDraft.text === "string"
      ? htmlDraft.text : "";
    const handoff = consumeCronChatHandoff(rawDeepLinkBackend || backendOfSession(key), key)
      || (deepLinkBackend !== rawDeepLinkBackend ? consumeCronChatHandoff(deepLinkBackend, key) : null);
    routerNavigate("/chat", { replace: true });
    // 深链多半指向**刚刚**建出来的会话（工作板点「运行」→ 后端在网关新建 per-card
    // subagent 会话 → 立刻跳过来），它还不在 sessions 里。而面板挂在
    // `active = sessions.find(key)` 上，找不到就整个不渲染 =「选择左侧一个会话开始」。
    // sessions 又只在 WS onopen / agents.changed / 手动刷新时才整体重拉，不会自己收录
    // 新会话 —— 于是空白一直挂着。先补一条合成行让面板立刻可用（与通知点击入口同一套
    // 兜底），再拉一次真列表把合成行换成真行（mergeSynthetic 会自动清理合成副本）。
    const { ensureSessionRow: ensure, refreshSessions: refreshList } = deepLinkDepsRef.current;
    const openLink = (seed?: SessionRow) => openChatSessionLink(key, {
      ensureSession: () => ensure(key, undefined, seed || (deepLinkBackend ? { backendId: deepLinkBackend } : undefined)),
      openSession: (targetKey) => openSessionDeepRef.current(targetKey),
      refreshSessions: refreshList,
      isCurrent: () => handledSessionLocationRef.current === locationIdentity && activeKeyRef.current === key,
      onOpened: () => {
        const assignment = routerLocation.state?.watchAssignment;
        if (assignment?.session === key && assignment.agentId === agentOf(key) && deepLinkBackend && nativeSessionLink
          && typeof assignment.messageId === "string" && assignment.messageId.length > 0) {
          setImmersive(false);
          setSessionBoardViewMode("chat");
          setPinnedOnly(false);
          const target = seed ?? sessionsRef.current.find((row: any) => row.key === key);
          pendingSearchJumpKeyRef.current = key;
          searchJumpRequestTokenRef.current = null;
          setPendingSearchJump({ key, messageId: assignment.messageId, agentId: assignment.agentId, sessionId: target?.sessionId,
            backendId: deepLinkBackend, agentName: target?.agentName ?? "", ts: null, snippet: "", query: "", token: ++searchJumpTokenRef.current });
        }
        if (!handoff && !draftText) return;
        if (draftText) setInput((current: string) => current ? current + "\n" + draftText : draftText);
        if (handoff) setQuote({ key, text: handoff.report });
        window.setTimeout(() => {
          if (activeKeyRef.current === key) composerRef.current?.focus();
        }, 60);
      },
      onError: (error) => setError(error instanceof Error ? error.message : String(error)),
    });
    const known = sessionsRef.current.find((row: any) => row.key === key);
    if (!isVisibleSession(known || { key })) return;
    if (!known && nativeSessionLink) {
      // Check source before creating a placeholder: automatic selection and
      // preview probes must never treat an undiscovered Desktop link as App.
      const openIntent = sessionOpenIntentRef.current;
      void fetchAllSessions().then((snapshot: any) => {
        if (handledSessionLocationRef.current !== locationIdentity || sessionOpenIntentRef.current !== openIntent) return;
        const row = snapshot.rows.find((session: any) => session.key === key);
        if (isVisibleSession(row)) void openLink(row);
      }).catch((error: any) => {
        if (handledSessionLocationRef.current === locationIdentity && sessionOpenIntentRef.current === openIntent) setError(error instanceof Error ? error.message : String(error));
      });
    } else void openLink();
  }, [routerLocation, routerNavigate, connected]);

  // 沉浸激活且位于聊天路由时给 <body> 打 data-immersive——styles.css 靠它把左侧
  // 导航抬到覆盖层之上并换暗玻璃底（Figma：沉浸模式导航栏保持可见可点）。
  // pathname 守卫 + cleanup 双保险：沉浸中切去别的页面、退出沉浸、组件卸载都必须
  // 摘掉标记，否则其它页面的侧栏会一直挂着沉浸配色。路由条件与 App.tsx 的 onChat
  // 同口径（/chat 与 /）。
  useEffect(() => {
    const onChatRoute = routerLocation.pathname === "/chat" || routerLocation.pathname === "/";
    if (immersive && onChatRoute) document.body.dataset.immersive = "1";
    else delete document.body.dataset.immersive;
    return () => {
      delete document.body.dataset.immersive;
    };
  }, [immersive, routerLocation.pathname]);

  // Load the active session's sealed/reset archive (older physical transcripts the
  // gateway rotated out on role-ordering-conflict resets — see the management-plane
  // /__api/sessions/archive route) and PREPEND it above the live thread, each
  // segment introduced by a reset divider. On-demand (keeps first paint fast);
  // OpenClaw + local gateway only (the backend reads its on-disk session store).
  const loadArchive = useCallback(async () => {
    const key = activeKeyRef.current;
    if (!key) return;
    const generation = archiveGenerationRef.current;
    const agent = agentOf(key);
    const archiveBackend = backendOfKnownAgent(agent);
    if (!supportsSessionArchive(chatBackendDescriptorsRef.current, archiveBackend)) {
      setArchive({ key, status: "unsupported" });
      return;
    }
    const preserveAnchor = capturePrependAnchor();
    setArchive({ key, status: "loading" });
    try {
      let pages = archivePagesRef.current;
      if (!pages || pages.key !== key) {
        const q = new URLSearchParams({ backend: archiveBackend, agentId: agent, key });
        const r = await fetch(`/__api/sessions/archive?${q.toString()}`);
        const data = (await r.json()) as {
          archive?: { supported: boolean; reason?: string; segments: Array<{ sealedAt: number | null; fromReset: boolean; truncated?: boolean; messages: unknown[] }> };
        };
        if (activeKeyRef.current !== key || generation !== archiveGenerationRef.current) return;
        const arc = data.archive;
        if (!r.ok || !arc) throw new Error("archive unavailable");
        if (!arc.supported) {
          setArchive({ key, status: "unsupported", error: arc.reason });
          return;
        }
        if (!arc.segments.length) {
          setArchive({ key, status: "empty" });
          return;
        }
        const raw = arc.segments.flatMap(seg => [
          { role: "system", __archiveDivider: { sealedAt: seg.sealedAt, fromReset: seg.fromReset, truncated: seg.truncated } },
          ...seg.messages,
        ]);
        pages = { key, raw, start: raw.length };
      }
      const start = chatHistoryPageStart(pages.raw, pages.start, key, true);
      const selected = pages.raw.slice(start);
      // A partial archive page still identifies the physical reset segment.
      if (!selected[0]?.__archiveDivider) {
        for (let i = start - 1; i >= 0; i--) {
          if (pages.raw[i].__archiveDivider) { selected.unshift(pages.raw[i]); break; }
        }
      }
      const prepend = await prepareHistoryMessages(key, selected);
      if (activeKeyRef.current !== key || generation !== archiveGenerationRef.current) return;
      setHistoryBoundaryKey(null);
      preserveAnchor();
      const previousLength = archivePrefixRef.current.key === key ? archivePrefixRef.current.msgs.length : 0;
      archivePagesRef.current = { ...pages, start };
      archivePrefixRef.current = { key, msgs: prepend }; // 供后续 loadHistory 刷新后贴回
      const visible = [...prepend, ...messagesRef.current.slice(previousLength)];
      messagesRef.current = visible; setMessages(visible);
      setArchive({ key, status: "loaded", count: chatHistoryWindow(selected, 1, key).count, hasMore: start > 0 });
    } catch (e) {
      if (activeKeyRef.current === key && generation === archiveGenerationRef.current) setArchive({ key, status: "error", error: e instanceof Error ? e.message : String(e) });
    }
  }, [capturePrependAnchor, prepareHistoryMessages]);

  return {
    loadEarlierHistory,
    openSession,
    loadArchive,
    maybeLoadArchive,
    openingSessionRef,
    sessionOpenIntentRef,
    routerNavigate,
    onThreadScroll,
    onThreadHistoryInput,
    jumpToLatest,
    sendCanvasWidgetPrompt,
  };
}
