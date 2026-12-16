// Extracted useChatSidebarData domain hook from ChatPageApp.
import { useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState } from "react";
import ChatContextMeter from "../../components/ChatContextMeter";
import { contextRepliesSinceBoundary,latestContextReply,sessionContextMeter } from "../../lib/chatContextMeter";
import {
sessionReadAt,supportsSessionUnread
} from "../../lib/chatUnread";
import { isBackgroundSession,isVisibleSession,sessionKindOf } from "../../lib/sessionKind";
import { sessionDisplayPreview } from "../../lib/sessionDisplay";
import { isChatAgentListed } from "../../lib/chatAgentRoster";
import {
backendOfSessionRows,supportsBackendSlash
} from "../../lib/chatBackend";
import {
chatSurfacesOf
} from "./chatCapabilities";
import {
searchGlobalChats
} from "../../api/client";


import {
SessionRow,
isSessionReplyPending,GLOBAL_SEARCH_PAGE_SIZE,globalSearchHitIdentity,agentOf,friendlySessionLabel,relTime,readLastActive,recordActivity,latestUnreadReplyTime,
latestHistoryPreview,normalize,isRealActivity
} from "./chatMessageModel";


export interface UseChatSidebarDataParams {
  globalSearchQuery: any;
  globalSearchTokenRef: any;
  globalSearchMoreAbortRef: any;
  globalSearchOpen: any;
  setGlobalSearch: any;
  globalSearch: any;
  globalSearchResultsRef: any;
  globalSearchSentinelRef: any;
  messages: any;
  activeKey: any;
  historyLoaded: any;
  recordHistoryPreview: any;
  allGroupChats: any;
  connected: any;
  historyVisible: any;
  historyError: any;
  activeGroupId: any;
  send: any;
  unreadState: any;
  unreadReady: any;
  listLive: any;
  sessions: any;
  runningKeys: any;
  unreadStateRef: any;
  sessionsRef: any;
  observeReply: any;
  agentRoster: any;
  interactiveRunsRef: any;
  realTimes: any;
  realTimeBounds: any;
  chosenSessions: any;
  previewTimes: any;
  promptAttentionByKey: any;
  backgroundApprovals: any;
  isSessionRunning: any;
  showSessionUnread: any;
  disabledBackends: any;
  backendOfKnownAgent: any;
  backendOfSession: any;
  fixedKey: any;
  routerNavigate: any;
  sessionOpenIntentRef: any;
  openingSessionRef: any;
  groupChats: any;
  activeAgentId: any;
  t: any;
  activeBackendDescriptor: any;
  active: any;
  activeRunInFlight: any;
  observedNativeRunBySessionRef: any;
  earlierHistory: any;
  searchHistoryWindowKeyRef: any;
  viewedSessionKey: any;
  activeAgentHeaderPanel: any;
  activeBackend: any;
  canDispatchComposerMessage: any;
  gatewayCompactions: any;
  runWaitBySession: any;
  compactContext: any;
  activeCaps: any;
  chatBackendDescriptors: any;
  compactGatewaySession: any;
  activeKeyRef: any;
  syntheticRowsRef: any;
  chatHistoryController: any;
  ensureSessionRow: any;
  openSession: any;
  realTimeFetchedRef: any;
  setRealTimes: any;
  setRealTimeBounds: any;
  mainActivityProbedRef: any;
  bumpSession: any;
}

export function useChatSidebarData(params: UseChatSidebarDataParams) {
  const {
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
    allGroupChats,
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
    promptAttentionByKey,
    backgroundApprovals,
    isSessionRunning,
    showSessionUnread,
    disabledBackends,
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
    openSession,
    realTimeFetchedRef,
    setRealTimes,
    setRealTimeBounds,
    mainActivityProbedRef,
    bumpSession,
  } = params;


  // Debounce the first page and invalidate every older page request when the
  // modal closes or the query changes.
  useEffect(() => {
    const q = globalSearchQuery.trim();
    const token = ++globalSearchTokenRef.current;
    globalSearchMoreAbortRef.current?.abort();
    globalSearchMoreAbortRef.current = null;
    if (!globalSearchOpen || !q) {
      setGlobalSearch({ status: "idle", data: null, loadingMore: false, loadMoreError: false });
      return;
    }
    const controller = new AbortController();
    setGlobalSearch({ status: "loading", data: null, loadingMore: false, loadMoreError: false });
    const timer = setTimeout(async () => {
      try {
        const data = await searchGlobalChats(q, {
          includeGroups: true,
          limit: GLOBAL_SEARCH_PAGE_SIZE,
          offset: 0,
          signal: controller.signal,
        });
        if (!controller.signal.aborted && globalSearchTokenRef.current === token) {
          setGlobalSearch({ status: "done", data, loadingMore: false, loadMoreError: false });
        }
      } catch (error) {
        if (!controller.signal.aborted && globalSearchTokenRef.current === token
          && (error as { name?: string })?.name !== "AbortError") {
          setGlobalSearch({ status: "error", data: null, loadingMore: false, loadMoreError: false });
        }
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [globalSearchOpen, globalSearchQuery]);

  const loadMoreGlobalSearch = useCallback(async () => {
    const q = globalSearchQuery.trim();
    const data = globalSearch.data;
    if (!globalSearchOpen || !q || globalSearch.status !== "done" || !data?.hasMore
      || data.nextOffset == null || globalSearch.loadingMore) return;
    const token = globalSearchTokenRef.current;
    const controller = new AbortController();
    globalSearchMoreAbortRef.current?.abort();
    globalSearchMoreAbortRef.current = controller;
    setGlobalSearch((current: any) => ({ ...current, loadingMore: true, loadMoreError: false }));
    try {
      const page = await searchGlobalChats(q, {
        includeGroups: true,
        limit: GLOBAL_SEARCH_PAGE_SIZE,
        offset: data.nextOffset,
        signal: controller.signal,
      });
      if (controller.signal.aborted || globalSearchTokenRef.current !== token) return;
      setGlobalSearch((current: any) => {
        if (current.status !== "done" || !current.data || current.data.query !== page.query) return current;
        const seen = new Set(current.data.results.map(globalSearchHitIdentity));
        const appended = page.results.filter((hit) => !seen.has(globalSearchHitIdentity(hit)));
        return {
          status: "done",
          loadingMore: false,
          loadMoreError: false,
          data: { ...page, offset: 0, results: [...current.data.results, ...appended] },
        };
      });
    } catch (error) {
      if (!controller.signal.aborted && globalSearchTokenRef.current === token
        && (error as { name?: string })?.name !== "AbortError") {
        setGlobalSearch((current: any) => ({ ...current, loadingMore: false, loadMoreError: true }));
      }
    } finally {
      if (globalSearchMoreAbortRef.current === controller) globalSearchMoreAbortRef.current = null;
    }
  }, [globalSearch.data, globalSearch.loadingMore, globalSearch.status, globalSearchOpen, globalSearchQuery]);

  // The existing results box is the scroll container. A bottom sentinel avoids
  // per-pixel scroll handlers and loads exactly one page at a time.
  useEffect(() => {
    if (!globalSearchOpen || globalSearch.status !== "done" || !globalSearch.data?.hasMore
      || globalSearch.loadingMore || globalSearch.loadMoreError) return;
    const root = globalSearchResultsRef.current;
    const sentinel = globalSearchSentinelRef.current;
    if (!root || !sentinel) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void loadMoreGlobalSearch();
    }, { root, rootMargin: "120px 0px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [globalSearch.data?.hasMore, globalSearch.loadMoreError, globalSearch.loadingMore,
    globalSearch.status, globalSearchOpen, loadMoreGlobalSearch]);

  // The active session's last REAL (non-heartbeat, non-error) message time, straight from the
  // loaded thread (accurate + live). Used by the selected session's header/menu;
  // the agent list ranks across foreground sessions independently of this selection.
  const activeRealTime = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (isRealActivity(m)) return m.ts ?? 0;
    }
    return 0;
  }, [messages]);
  // The active agent's sub-line + ROW TIME, derived from the SAME live thread (no separate
  // fetch): the last thread-VISIBLE message with text（错误泡也算——点开看到什么，行就预览什么、
  // 标什么时候）。返回 {text, ts}：text 进副标题，ts 进行时间显示——两者永远说同一条消息。
  // agents memo 的 rowTime 只用于活跃行的时间显示；排序由跨前台会话的 rank 决定。
  const activeRealPreview = useMemo(() => latestHistoryPreview(messages), [messages]);
  // The left list shows one entry PER AGENT (sessions grouped by agent id); the
  // active agent's individual sessions are switched from the header instead.
  // 活跃线程加载后，把它的预览文本/时间写穿到 previews/previewTimes（探针跳过活跃 agent，
  // 否则刚切换过会话的 agent 在变为非活跃的瞬间查不到 previewTimes[chosenKey]，行会闪一下
  // 跌到 rank、再被探针补扫拉回）。写穿后活跃→非活跃切换两个分支读到同一个值，零跳变。
  useEffect(() => {
    if (!activeKey || !historyLoaded) return;
    recordHistoryPreview(activeKey, messages);
  }, [activeKey, historyLoaded, messages, recordHistoryPreview]);

  // 群成员在群里用的内部会话不进入普通会话列表（原生的由服务端过滤，外部后端的在这里排除）。
  const groupInternalKeys = useMemo(() => new Set(allGroupChats.flatMap((gc: any) => Array.isArray(gc.internalSessionKeys)
    ? gc.internalSessionKeys : [])), [allGroupChats]);
  // Let the first open conversation paint before background previews compete
  // for the same socket. A slow or unavailable selection must not stall the sidebar.
  const [sidebarReadsStarted, setSidebarReadsStarted] = useState(false);
  useEffect(() => {
    if (fixedKey || sidebarReadsStarted || !connected) return;
    if (historyVisible || historyError || activeGroupId) {
      setSidebarReadsStarted(true);
      return;
    }
    const fallback = window.setTimeout(() => setSidebarReadsStarted(true), 2500);
    return () => window.clearTimeout(fallback);
  }, [fixedKey, sidebarReadsStarted, connected, historyVisible, historyError, activeGroupId]);

  const pendingSidebarReads = useRef(new Map<string, { revision: number; request: ReturnType<typeof send> }>());
  const readSidebarHistory = useCallback((key: string, revision: number) => {
    const reads = pendingSidebarReads.current;
    const pending = reads.get(key);
    if (pending?.revision === revision) return pending.request;
    const request = send("chat.history", { sessionKey: key, limit: 150, maxChars: 320, previewOnly: true }).finally(() => {
      if (reads.get(key)?.request === request) reads.delete(key);
    });
    reads.set(key, { revision, request });
    return request;
  }, [send]);
  // updatedAt only schedules an authority read: metadata and heartbeat acks are not unread.
  // Only catalogued sessions qualify, so broadcast-only cron keys cannot create phantom badges.
  const unreadProbedRef = useRef(new Map<string, number>());
  useEffect(() => { unreadProbedRef.current.clear(); }, [unreadState.installationId]);
  useEffect(() => {
    if (!sidebarReadsStarted || !unreadReady || !connected || !listLive) return;
    let stopped = false;
    void (async () => {
      for (const row of sessions) {
        if (stopped) break;
        const revision = row.updatedAt ?? 0;
        if (runningKeys.has(row.key) || isSessionReplyPending(row)) {
          unreadProbedRef.current.delete(row.key); // Completion may retain the same list timestamp.
          continue;
        }
        if (groupInternalKeys.has(row.key) || !supportsSessionUnread(row.key, row.kind)
          // Old Cron results still supply latest-result navigation; the unread cutoff
          // is applied separately when displaying badges.
          || (sessionKindOf(row.key, row.kind) !== "cron"
            && revision <= sessionReadAt(unreadStateRef.current, row.key, row.kind))
          || unreadProbedRef.current.get(row.key) === revision) continue;
        unreadProbedRef.current.set(row.key, revision);
        try {
          const res = await readSidebarHistory(row.key, revision);
          if (!Array.isArray(res?.payload?.messages)) throw new Error("Missing history");
          if (sessionsRef.current.some((s: any) => s.key === row.key)) {
            const msgs = res.payload.messages.map(normalize);
            if (!observeReply(row.key, latestUnreadReplyTime(row.key, msgs))) unreadProbedRef.current.delete(row.key);
            recordHistoryPreview(row.key, msgs);
          }
        } catch {
          unreadProbedRef.current.delete(row.key); // Retry on a later authoritative refresh.
        }
      }
    })();
    return () => { stopped = true; };
  }, [sidebarReadsStarted, unreadReady, unreadState.installationId, connected, listLive, sessions, groupInternalKeys, runningKeys, readSidebarHistory, observeReply, recordHistoryPreview]);
  const agents = useMemo(() => {
    const map = new Map<string, SessionRow[]>();
    for (const s of sessions) {
      if (groupInternalKeys.has(s.key)) continue;
      // Keep unfinished/empty Cron sessions in the authority-read catalog, not
      // in chat navigation. The existing reply probe publishes their first
      // completed result; metadata and saved process steps cannot promote them.
      if (sessionKindOf(s.key, s.kind) === "cron" && !(unreadState.replies[s.key] > 0)) continue;
      const a = agentOf(s.key);
      if (!isChatAgentListed(agentRoster, backendOfSessionRows([s], s.key, a), a)) continue;
      const arr = map.get(a);
      if (arr) arr.push(s);
      else map.set(a, [s]);
    }
    const list = Array.from(map.entries()).map(([agentId, ss]) => {
      const sorted = ss.slice().sort((x, y) => (y.updatedAt ?? 0) - (x.updatedAt ?? 0));
      // sessions includes Cron only after a completed result has been observed.
      // foreground = 挑「行代表会话 / 行时间 / 排序」的候选池，仍排除后台会话——否则心跳
      // phantom 会当上代表：行反复浮顶、点开永远空白（R153 Vincent 事故）。全是后台会话
      // 的 agent 退回全量，行才不会空着。
      const foreground = sorted.filter((s) => !isBackgroundSession(s.key, s.kind));
      // Status follows the current interaction rather than the session's origin.
      // Scheduled work has a separate agent-level status. Only user turns
      // participate in typing indicators and live conversation navigation.
      const statusSessions = sorted.filter((s) => !isBackgroundSession(s.key, s.kind)
        || interactiveRunsRef.current.has(s.key));
      return { agentId, sessions: sorted, foreground: foreground.length ? foreground : sorted, statusSessions };
    });
    const aAgent = activeKey ? agentOf(activeKey) : null;
    // Foreground activity keeps the existing heartbeat-safe ordering. Cron joins only
    // after a real reply has been observed; a schedule/metadata bump is not a message.
    const activityOf = (s: SessionRow) => isBackgroundSession(s.key, s.kind)
      ? unreadState.replies[s.key] ?? 0
      : realTimes[s.key] ?? realTimeBounds[s.key] ?? s.updatedAt ?? 0;
    const rankOf = (g: { foreground: SessionRow[]; sessions: SessionRow[] }) => {
      const foregroundTime = Math.max(0, ...g.foreground.map(s => realTimes[s.key] ?? realTimeBounds[s.key] ?? 0))
        || (g.foreground[0]?.updatedAt ?? 0);
      return Math.max(foregroundTime, ...g.sessions.filter(s => sessionKindOf(s.key, s.kind) === "cron")
        .map(s => unreadState.replies[s.key] ?? 0));
    };
    // Idle rows return to their latest result even after its unread badge clears.
    // Explicit selection in the session menu remains stable until the user clicks again.
    const latestKeyOf = (g: { agentId: string; sessions: SessionRow[]; foreground: SessionRow[] }) =>
      g.sessions.filter(s => supportsSessionUnread(s.key, s.kind)
        && (!isBackgroundSession(s.key, s.kind) || (unreadState.replies[s.key] ?? 0) > 0))
        .sort((a, b) => activityOf(b) - activityOf(a) || a.key.localeCompare(b.key))[0]?.key
        || g.foreground.find(s => s.key === chosenSessions[g.agentId])?.key || g.foreground[0]?.key || "";
    // rowTime = 行上「显示」的时间：活跃 agent 用实时线程预览；openSession 清空 messages 到
    // loadHistory 落地的间隙 ts=0，先落该行原本显示的 previewTimes[shownKey]（防止点击瞬间
    // 切到空预览的闪跳），都没有才落 rank。rowTime 跟随预览，只用于显示；
    // 排序使用跨会话的真实消息时间，不因选中旧会话而下沉。
    const rowTimeOf = (g: { agentId: string; sessions: SessionRow[] }, shownKey: string, rank: number) =>
      (g.agentId === aAgent && shownKey === activeKey && !activeGroupId ? activeRealPreview.ts : 0)
        || previewTimes[shownKey] || unreadState.replies[shownKey] || rank;
    const ranked = list.map((g) => {
      const rank = rankOf(g);
      const latestKey = latestKeyOf(g);
      // Approvals outrank input and previews. Foreground prompts keep their
      // existing route, and background approvals open their own task details.
      const approvalKey = g.statusSessions.find((s) => promptAttentionByKey[s.key] === "approval")?.key;
      const backgroundApprovalKey = approvalKey ? undefined : g.statusSessions.find((s) => backgroundApprovals.has(s.key))?.key;
      const inputKey = g.statusSessions.find((s) => promptAttentionByKey[s.key] === "input")?.key;
      const attentionKey = approvalKey || backgroundApprovalKey || inputKey || "";
      const backgroundTaskId = backgroundApprovalKey ? backgroundApprovals.get(backgroundApprovalKey) : undefined;
      const attention = backgroundTaskId ? "approval" : promptAttentionByKey[attentionKey];
      const runningKey = g.statusSessions.filter((s) => isSessionRunning(s.key))
        .sort((a, b) => activityOf(b) - activityOf(a) || a.key.localeCompare(b.key))[0]?.key;
      const unreadKey = g.sessions.filter(showSessionUnread)
        .sort((a, b) => (unreadState.replies[b.key] ?? 0) - (unreadState.replies[a.key] ?? 0))[0]?.key;
      const liveKey = attentionKey || runningKey;
      const targetKey = liveKey || unreadKey || latestKey;
      const previewKey = liveKey || (g.agentId === aAgent && !activeGroupId && activeKey
        && g.sessions.some(s => s.key === activeKey) ? activeKey : targetKey);
      return { ...g, rank, previewKey, targetKey, runningKey, attention, backgroundTaskId,
        rowTime: rowTimeOf(g, previewKey, rank), unread: !!unreadKey };
    });
    ranked.sort((a, b) => b.rank - a.rank || a.agentId.localeCompare(b.agentId));
    // 只隐藏用户在设置页**主动断开**的后端——那是明确意图，留一堆灰行反而碍事。
    // 意外断线（网关重启、抖动）不再隐藏：行留在原位、**位置不变**（不做离线下沉，
    // 排序仍按最近消息），由 statusOf 灰下去。此前按 connected 过滤，
    // 网关一重启整组 agent 当场蒸发，是「聊着聊着 AI 全没了」的最后一刀。
    // 正在启动（startingBackends）本来就不该隐藏，现在天然涵盖。
    return disabledBackends.size ? ranked.filter((g) => !disabledBackends.has(backendOfSession(g.sessions[0].key))) : ranked;
  }, [sessions, agentRoster, groupInternalKeys, disabledBackends, realTimes, realTimeBounds, activeKey, activeGroupId, previewTimes, activeRealPreview, chosenSessions, unreadState, promptAttentionByKey, backgroundApprovals, showSessionUnread, isSessionRunning, backendOfSession]);
  // 单聊与群聊共用按最新消息倒序的列表。群资料修改不推进排序；无消息的群以创建时间兜底。
  const chatList = useMemo(() => [
    ...groupChats.map((group: any) => ({ kind: "group" as const, group, key: "group:" + group.group.id,
      time: group.lastMessage?.createdAt ?? group.group.createdAt })),
    ...agents.map((agent) => ({ kind: "agent" as const, agent, key: "agent:" + agent.agentId, time: agent.rank })),
  ].sort((a, b) => b.time - a.time || a.key.localeCompare(b.key)), [groupChats, agents]);
  const agentListRef = useRef<HTMLDivElement>(null);
  const updateAgentListFade = useCallback(() => {
    const list = agentListRef.current;
    if (!list) return;
    const overflow = list.scrollHeight - list.clientHeight;
    // Match the Inspiration growth list without rerendering chat on scroll.
    list.toggleAttribute("data-scrolled", overflow > 1 && list.scrollTop > 1);
    list.toggleAttribute("data-more", overflow > 1 && list.scrollTop < overflow - 1);
  }, []);
  useLayoutEffect(() => {
    const list = agentListRef.current;
    if (!list) return;
    updateAgentListFade();
    const observer = new ResizeObserver(updateAgentListFade);
    observer.observe(list);
    return () => observer.disconnect();
  }, [chatList.length, updateAgentListFade]);

  // A temporary main row can disappear when the first successful list
  // contains only real session IDs. Follow that Agent, never a new selection.
  const offlineSelection = useRef<{ key: string; backend: string; intent: number } | null>(null);
  useEffect(() => {
    if (active || !activeKey || activeGroupId) {
      offlineSelection.current = active?.agentOffline && !activeGroupId
        ? { key: active.key, backend: activeBackend, intent: sessionOpenIntentRef.current } : null;
      return;
    }
    const previous = offlineSelection.current;
    if (!previous || previous.key !== activeKey || previous.intent !== sessionOpenIntentRef.current || openingSessionRef.current) return;
    const target = agents.find(group => group.agentId === activeAgentId)?.targetKey;
    if (!target || backendOfSession(target) !== previous.backend) return;
    offlineSelection.current = null;
    void openSession(target);
  }, [active, activeKey, activeAgentId, activeBackend, activeGroupId, agents, backendOfSession, openSession]);

  const activeAgentSessions = useMemo(
    () => agents.find((g) => g.agentId === activeAgentId)?.sessions ?? [],
    [agents, activeAgentId],
  );
  const mainSessionKey = activeAgentSessions.find((s) => s.mainSession)?.key;
  // 会话切换器（普通 header 的 ChatSessionMenu + 沉浸模式的浮层）共用的一份行数据。
  // 时间口径与 agent 行一致：选中会话用线程底部可见的最后一条（含错误泡），其余按已学到
  // 的 preview/真实时间 —— 行、头部、菜单三处永不互相矛盾。
  // 主会话排首位，其余按行上显示的时间倒序排列。
  const sessionMenuRows = useMemo(
    () =>
      activeAgentSessions.map((s) => {
        const ts =
          (s.key === activeKey ? activeRealPreview.ts || activeRealTime : 0) ||
          previewTimes[s.key] ||
          realTimes[s.key] ||
          s.updatedAt;
        const title = friendlySessionLabel(s, t);
        return {
          key: s.key,
          kind: s.kind,
          source: s.source,
          codexDesktopSourceError: s.codexDesktopSourceError,
          codexDesktopWriter: s.codexDesktopWriter,
          inspirationId: s.inspirationId,
          title,
          sub: sessionDisplayPreview(s, title),
          time: ts ? relTime(ts, t("chat.justNow")) : "",
          ts: ts ?? 0,
          unread: showSessionUnread(s),
        };
      }).sort((a, b) => Number(b.key === mainSessionKey) - Number(a.key === mainSessionKey) || b.ts - a.ts),
    [activeAgentSessions, mainSessionKey, activeKey, activeRealPreview, activeRealTime, previewTimes, realTimes, showSessionUnread, t],
  );
  // Missing session metadata means an unknown window. The list-level default
  // can be a generic 200k fallback or belong to another model/backend.
  const nativeMeter = activeBackendDescriptor?.surfaces.agentHarness === true;
  const contextMeter = sessionContextMeter(active, nativeMeter);
  const contextRunInFlight = activeRunInFlight || isSessionReplyPending(active ?? undefined);
  const contextRunId = contextRunInFlight && active ? observedNativeRunBySessionRef.current.get(active.key) : undefined;
  const hasContextHistory = !!active && activeBackendDescriptor?.surfaces.runtimeBindings && historyLoaded
    && earlierHistory.key === active.key && searchHistoryWindowKeyRef.current !== active.key;
  const contextReplies = useMemo(() => hasContextHistory ? contextRepliesSinceBoundary(messages, contextRunId) : null,
    [hasContextHistory, messages, contextRunId]);
  const contextReply = !contextReplies ? null : contextRunInFlight
    ? Array.from(contextReplies.values()).find(reply => reply.context) ?? null
    : latestContextReply(messages);
  const contextIndicator = active && (contextMeter || nativeMeter) && viewedSessionKey === active.key && !activeAgentHeaderPanel && (
    <ChatContextMeter key={JSON.stringify([activeBackend, active.key])} meter={contextMeter} native={nativeMeter}
      backend={activeBackend} agentId={agentOf(active.key)} sessionKey={active.key} product={active.productContext}
      reply={contextReply} contextReplies={contextReplies} usageObservedAt={active.contextUsage?.observedAt} runInFlight={contextRunInFlight}
      busy={!canDispatchComposerMessage(active.key) || contextRunInFlight}
      compacting={gatewayCompactions.current.has(active.key) || !!active.productContext?.pendingRunId
        || runWaitBySession[active.key]?.stage === "compacting"}
      onCompact={nativeMeter ? compactContext : supportsBackendSlash(activeBackend, activeCaps, chatSurfacesOf(chatBackendDescriptors, activeBackend)) ? () => {
        if (canDispatchComposerMessage(active.key)) void compactGatewaySession(active.key, "", "/compact");
      } : undefined} />
  );

  // Once the agent list is ready (seeded from cache or fetched over WS), land
  // the user back in the LAST SESSION they had open (persisted per origin) —
  // falling back to the first Agent's main or most recent session when
  // there's no record or it no longer exists (deleted / backend offline).
  // activeKey becomes non-null after the first pick, so it never re-selects
  // (selection stays sticky when the list reorders/refreshes).
  useEffect(() => {
    if (activeKeyRef.current) return;
    if (fixedKey) {
      void chatHistoryController.bootstrap(fixedKey);
      return;
    }
    if (agents.length === 0) return;
    // A deep-link placeholder has no authoritative source yet. Its explicit
    // open resolves that first; automatic restoration must not race it.
    const restorableSessions = agents.flatMap(group => group.sessions)
      .filter(session => !syntheticRowsRef.current.has(session.key));
    if (!restorableSessions.length) return;
    const last = readLastActive();
    const restorable = last && restorableSessions.some(session => session.key === last);
    const first = restorableSessions[0];
    const main = restorableSessions.find(session => session.mainSession && agentOf(session.key) === agentOf(first.key));
    void chatHistoryController.bootstrap(restorable ? (last as string) : (main ?? first).key);
  }, [agents, activeKey, chatHistoryController, fixedKey]);

  // One-shot hand-off from a CLICKED chat desktop notification: the app-level
  // <Notifier/> stashed the session key in sessionStorage and navigated to
  // #/chat. Open it on mount (wins the initial selection, like the handoff above),
  // and also while ChatPage is already mounted via the custom event the Notifier
  // dispatches. ChatPage itself never fires notifications — it only consumes the click.
  useEffect(() => {
    if (fixedKey) return;
    const PENDING = "openclaw.pendingChatSession";
    const openNotification = (key: string) => {
      const row = sessionsRef.current.find((session: any) => session.key === key);
      // A notification from before the upgrade may precede the roster.
      // Resolve an unknown target via the same source check as deep links.
      if (!row) {
        routerNavigate("/chat?session=" + encodeURIComponent(key));
        return;
      }
      if (isVisibleSession(row)) void openSession(key);
    };
    try {
      const pending = sessionStorage.getItem(PENDING);
      if (pending) {
        sessionStorage.removeItem(PENDING);
        openNotification(pending);
      }
    } catch { /* ignore */ }
    const onOpen = (e: Event) => {
      const key = (e as CustomEvent<string>).detail;
      try { sessionStorage.removeItem(PENDING); } catch { /* ignore */ }
      if (typeof key === "string" && key) openNotification(key);
    };
    window.addEventListener("openclaw:open-chat-session", onOpen as EventListener);
    return () => window.removeEventListener("openclaw:open-chat-session", onOpen as EventListener);
  }, [fixedKey, openSession, routerNavigate]);

  // (The sub-line preview is no longer a separate shallow fetch — for the ACTIVE agent
  // it derives from the live thread via `activeRealPreview`; for every OTHER agent it is
  // captured by the deep heartbeat-filtering scan below, the SAME pass that seeds the row
  // time. One scan feeds both, so a heartbeat-saturated agent's last real line is found
  // instead of falling back to the session count.)

  // Seed each NON-active agent's row time + sort with its last REAL (non-heartbeat) message time,
  // so an idle-but-heartbeating agent shows its true last-chat time and stops being pinned to the
  // top by heartbeats. Heartbeat acks run deep (Ada's last real line was ~123 back) so scan wider
  // (limit 150); skip ALL `isHeartbeatNoise` (bare + status acks + `[OpenClaw]` polls). Found →
  // record (max-write survives races); not found (real chat >150 back) → leave unset, the row
  // falls back to updatedAt. Deduped per key (heartbeats don't re-trigger). The ACTIVE agent is
  // skipped — its history load and live replies already write the per-session time.
  //
  // This SAME deep scan also captures the row's sub-line PREVIEW (one fetch feeds both): filtering
  // 30 messages couldn't see past a heartbeat run, so heartbeat-heavy agents fell back to "N
  // sessions" — the depth, not the filter, was the gap. Preview + time use the SAME filter
  // (`isHeartbeatNoise`, both roles) = the thread's filter, so the row shows the agent's last
  // GENUINE message (heartbeat acks never leak into the row, matching the thread).
  useEffect(() => {
    if (!sidebarReadsStarted) return;
    let stop = false;
    // Run the scans SEQUENTIALLY (one in-flight at a time) so a dozen deep fetches don't saturate
    // the single chat WS and starve loadHistory on first paint. `stop` halts starting new scans
    // when this effect re-runs; the in-flight one still writes (max-write is race-safe).
    void (async () => {
      for (const g of agents) {
        if (stop) break;
        if (g.agentId === activeAgentId) continue;
        const key = g.previewKey || g.sessions[0]?.key; // 扫行实际展示的会话（记住的选择→rep）
        const revision = g.sessions.find(session => session.key === key)?.updatedAt ?? 0;
        if (!key || realTimeFetchedRef.current.get(key) === revision) continue;
        realTimeFetchedRef.current.set(key, revision);
        try {
          const res = await readSidebarHistory(key, revision);
          const msgs: any[] = res?.payload?.messages || [];
          const normalized = msgs.map(normalize);
          observeReply(key, latestUnreadReplyTime(key, normalized));
          recordHistoryPreview(key, normalized);
          const ts = [...normalized].reverse().find(isRealActivity)?.ts ?? 0;
          if (ts > 0) {
            setRealTimes((p: any) => ({ ...p, [key]: Math.max(p[key] ?? 0, ts) }));
            recordActivity(key, ts); // 持久化探针学到的真实时间 → 冷启动/refetch 首屏即按真实时间排序
          } else {
            // 150 条窗口全是机械段（心跳 30min×4 条/轮 ≈ 18h 刷满）：记上界，别落回心跳 updatedAt。
            const oldest = msgs.find((x) => typeof x?.timestamp === "number")?.timestamp ?? 0;
            if (oldest > 0) setRealTimeBounds((p: any) => ({ ...p, [key]: Math.min(p[key] ?? Infinity, oldest) }));
          }
        } catch {
          realTimeFetchedRef.current.delete(key); // failed → retry next pass
        }
      }
    })();
    return () => {
      stop = true;
    };
  }, [sidebarReadsStarted, agents, activeAgentId, readSidebarHistory, observeReply, recordHistoryPreview]);

  // Keep the most-recent landing honest about the persistent `:main` thread. The
  // gateway's sessions.list `updatedAt` for `:main` is stale — channel (Telegram) /
  // heartbeat appends never advance it (§9) — so a freshly-minted side session (e.g.
  // a `/new` dashboard:<uuid>) can outrank main, and opening the agent then lands on
  // that side session while main's history appears to vanish. For each agent whose
  // main session ISN'T already on top, probe its TRUE last-message time once and
  // bump+record it (the same correction loadHistory does on open, but proactive) so
  // main sorts by real activity. If a channel session is GENUINELY newer, main still
  // sits below it (R10.7 land-on-most-recent preserved). Recorded to the persistent
  // activity map so later loads self-correct before first paint.
  useEffect(() => {
    if (!sidebarReadsStarted) return;
    let cancelled = false;
    void (async () => {
      for (const g of agents) {
        if (cancelled) break;
        const mainKey = `agent:${g.agentId}:main`;
        if (g.sessions[0]?.key === mainKey) continue; // already on top → ranked right
        if (mainActivityProbedRef.current.has(mainKey)) continue; // one-shot per mount
        if (!g.sessions.some((s) => s.key === mainKey)) continue; // no visible main session
        mainActivityProbedRef.current.add(mainKey);
        try {
          // maxChars 8 会把 HEARTBEAT_OK 截成识别不了的普通文本，旧版据此把 raw 心跳时间写进
          // 单调只增的持久化 activity——永久污染真实口径。提高 maxChars 用 isRealActivity 分类：
          // 持久化只收真实时间；bumpSession 仍用 raw ts（落地/rep 选择要的就是「最近发生过事」）。
          const res: any = await send("chat.history", { sessionKey: mainKey, limit: 8, maxChars: 400, previewOnly: true });
          const msgs: any[] = res?.payload?.messages || [];
          const ts = msgs.reduce((m, x) => (typeof x?.timestamp === "number" && x.timestamp > m ? x.timestamp : m), 0);
          let realTs = 0;
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (isRealActivity(normalize(msgs[i]))) { realTs = typeof msgs[i]?.timestamp === "number" ? msgs[i].timestamp : 0; break; }
          }
          if (!cancelled && ts > 0) {
            if (realTs > 0) recordActivity(mainKey, realTs);
            bumpSession(mainKey, ts);
          }
        } catch {
          if (!cancelled) mainActivityProbedRef.current.delete(mainKey); // failed → retry next pass
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sidebarReadsStarted, agents, send, bumpSession]);

  return {
    sidebarReadsStarted,
    loadMoreGlobalSearch,
    activeRealTime,
    activeRealPreview,
    groupInternalKeys,
    agents,
    chatList,
    agentListRef,
    updateAgentListFade,
    activeAgentSessions,
    mainSessionKey,
    sessionMenuRows,
    contextIndicator,
  };
}
