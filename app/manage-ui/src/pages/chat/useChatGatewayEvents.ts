// Extracted WebSocket /__chatws gateway connection lifecycle and streaming event reducer.
import { restoreChatTelemetryOperation,telemetryModel } from "../../lib/productTelemetry";
import { useEffect } from "react";
import { validPluginAppCallId } from "../../lib/turnTimeline";
import { observedChatTerminal } from "../../lib/chatTerminalObservation";
import { updateChatRunWait } from "../../components/ChatRunWait";
import { publishSystemIssue } from "../../lib/system-issues";
import { inspirationCitations } from "../../lib/markdown";
import { normalizeNativePagePart } from "../../lib/chatUiContent";
import { createNativeChatFrameAssembler } from "../../lib/nativeChatUiFrames";
import {
clearLiveTurnState,rejectPendingRpcForSocket,takePendingRpc
} from "../../lib/chatRuntime";
import { chatRecoveryCode } from "../../components/ChatRecoveryActions";
import {
isExplicitChatSendRejection
} from "../../lib/chatSendRecovery";
import {
chatPromptAttentionOf,type ChatPromptEntry
} from "../ChatPromptCard";
import {
shouldRefreshSessionBoardEvent
} from "../chat-session-board/sessionBoardModel";
import { mergeToolArgs,toolResultFailed } from "../../lib/turnTimeline";
import {
isLiveChatState,projectSteeredLiveText,upsertPromptEntry
} from "../../lib/chatBackend";
import {
supportsAuthoritativeOperationRecovery,usesChatOperationKind
} from "./chatCapabilities";
import { emitGroupConnection } from "../../lib/groupSendJournal";
import {
emitGroupChanged
} from "../../lib/groupChat";


import {
gatewayAdvertises,gatewaySupportsQuestions,
gatewaySupportsProgressCards,
normalizeGatewayContract,normalizeOpenClawQuestionPrompt,
isOpenClawQuestionPrompt,progressCardPlan,Usage,agentOf,pendingChatSendStore,readPendingTrackedSends,hasPendingTrackedSend,
forgetPendingTrackedSend,isHeartbeatAckText,isNoiseForPreview,contentToText,knownInputEstimate,
normalize,formatToolOutput,applyNativeUiDelta,
canvasPartsFromContent,
applyDelta,
applyToolStream,
settlePendingAssistant,finalizeAssistant,isRealActivity,publishedHtmlAttachment,taskTerminalDisplay
} from "./chatMessageModel";


// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface UseChatGatewayEventsParams {
  liveToolsRef: any;
  pendingThinkingRef: any;
  pendingPlanRef: any;
  liveTextRef: any;
  steerTextBaselineRef: any;
  liveTimelinesRef: any;
  wsRef: any;
  hadConnectedRef: any;
  fixedKey: any;
  setConnected: any;
  subagentActivity: any;
  setEverConnected: any;
  setError: any;
  refreshGroupChats: any;
  inFlightRef: any;
  nativeStopsRef: any;
  interactiveRunsRef: any;
  runStatusBySessionRef: any;
  steerBySessionRef: any;
  observedRunBySessionRef: any;
  observedNativeRunBySessionRef: any;
  setRunningKeys: any;
  setSending: any;
  activeKeyRef: any;
  send: any;
  chatHistoryController: any;
  refreshSessions: any;
  verifyPendingTrackedSends: any;
  requestNativeStop: any;
  pending: any;
  tRef: any;
  gatewayContractRef: any;
  execApprovals: any;
  setGatewayContract: any;
  setWatchPrompts: any;
  sessionsRefreshTimerRef: any;
  questionEventEpochRef: any;
  pendingPromptsRef: any;
  replacePendingPrompts: any;
  renderLiveStateForSession: any;
  progressEventEpochRef: any;
  refreshOpenClawProgressCard: any;
  sessionBoardProbeEpochRef: any;
  setSessionBoardLoading: any;
  sessionBoardStaleRef: any;
  setSessionBoardStale: any;
  sessionBoardRefreshTimerRef: any;
  setSessionBoardReload: any;
  setBackgroundApprovalRevision: any;
  setBackgroundRevision: any;
  loadHistory: any;
  activeGroupIdRef: any;
  historyErrorRef: any;
  historyPager: any;
  setCapsEpoch: any;
  setRuntimeModelsEpoch: any;
  refreshStatusRef: any;
  chatBackendDescriptorsRef: any;
  backendOfSession: any;
  acceptTrackedSend: any;
  sessionSupportsDurableStop: any;
  chatBackendDescriptors: any;
  telemetrySends: any;
  openclawPreamblesRef: any;
  timelineFeed: any;
  setVerificationKeys: any;
  terminalObservedSendRef: any;
  sendObservationEpochRef: any;
  clearNativeStop: any;
  restoreRejectedSend: any;
  setRunWaitBySession: any;
  markInFlight: any;
  progressCardsRef: any;
  setMessages: any;
  slashWatchdogRef: any;
  updateSessionMessages: any;
  displayPromptsFor: any;
  restoreDismissedPlan: any;
  reloadOnFinalRef: any;
  bumpSession: any;
  rememberChosen: any;
  advanceRealActivity: any;
  setPreviewTimes: any;
  setPreviews: any;
  setSessions: any;
  decorateHistoryWithLiveState: any;
  historyRefreshKeyRef: any;
  historyRefreshTimerRef: any;
  activeKey: any;
  gatewayContract: any;
  recoverOpenClawQuestions: any;
}

export function useChatGatewayEvents(params: UseChatGatewayEventsParams): void {
  const {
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
  } = params;

  useEffect(() => {
    // Connection lifecycle: auto-reconnect with a flat 3s backoff. A dropped
    // socket (gateway restart, broker blip) self-heals instead of leaving the
    // page dead-offline until a manual reload; onopen re-pulls the list and the
    // active history. Cold start renders a neutral "连接中…" banner — the hard
    // "连接出错" error only appears for a connection that had been established
    // (or once retries keep failing past the grace window).
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let failedAttempts = 0;
    const connect = () => {
      if (closed) return;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      // 每次建立新 socket 都从干净的实时轮次开始；主动发送前仍会按当前 session 再清一次。
      clearLiveTurnState(liveToolsRef.current, pendingThinkingRef.current, pendingPlanRef.current);
      liveTextRef.current.clear();
      steerTextBaselineRef.current.clear();
      // R339:半截的直播时间线同样不能跨连接继承(留档的 lastTurnStepsRef 保留——
      // 它只描述已终结的回合,与连接无关)。
      liveTimelinesRef.current.clear();
      const ws = new WebSocket(`${proto}://${location.host}/__chatws`);
      wsRef.current = ws;
      const nativeFrames = createNativeChatFrameAssembler();
      let incoming = Promise.resolve();
      ws.onopen = async () => {
      const isReconnect = hadConnectedRef.current;
      hadConnectedRef.current = true;
      failedAttempts = 0;
      setConnected(true);
      subagentActivity.connect([]);
      setEverConnected(true);
      emitGroupConnection();
      setError(null);
      if (!fixedKey) void refreshGroupChats();
      if (isReconnect) {
        // In-flight marks belong to the DEAD socket: their final/error events
        // are gone (Hermes runs emit only to the old connection; a restarted
        // gateway killed the run). Without this the composer shows "生成中"
        // forever. A still-running gateway turn's outcome re-arrives via
        // session.message / the loadHistory below regardless.
        inFlightRef.current = new Set([
          ...readPendingTrackedSends().filter(entry => entry.terminalObserved !== true).map(entry => entry.key),
          ...nativeStopsRef.current.keys(),
        ]);
        interactiveRunsRef.current = new Set(inFlightRef.current);
        runStatusBySessionRef.current.clear();
        steerBySessionRef.current.clear();
        observedRunBySessionRef.current.clear();
        observedNativeRunBySessionRef.current.clear();
        setRunningKeys(new Set(inFlightRef.current));
        setSending(inFlightRef.current.has(activeKeyRef.current || ""));
      }
      try {
        // proxy-gateway processes chat.ui.capabilities synchronously in frame
        // order, so pipelining avoids a full WS RTT before history & sessions.
        void send("chat.ui.capabilities", { nativeUiArtifactsV1: true }).catch(() => {});
        void send("sessions.subscribe", {}).catch(() => {});
        void chatHistoryController.connectionOpened(isReconnect);
        await refreshSessions();
        void verifyPendingTrackedSends();
        for (const target of nativeStopsRef.current.values()) void requestNativeStop(target, true);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    };
      ws.onclose = () => {
        // close 必须结算该 socket 的请求；随后再核对身份，避免旧 close 改写新连接状态。
        rejectPendingRpcForSocket(pending.current, ws,
          Object.assign(new Error(tRef.current("chat.connectionError")), { receiptUncertain: true }));
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        gatewayContractRef.current = null;
        subagentActivity.connect(null);
        execApprovals.connect(null);
        setGatewayContract(null);
        setWatchPrompts([]);
        setConnected(false);
        if (!closed) retryTimer = setTimeout(connect, 3000);
      };
      ws.onerror = () => {
        failedAttempts += 1;
        // 曾经连上过 → 这是**掉线**，不是错误：3s 自动重连就在跑，横幅走下面 `!connected`
        // 那支中性的「正在重连」。此前这里一律翻红「连接出错」，让一次几秒就自愈的抖动
        // 看起来像需要用户动手修的故障。只有冷启动连续失败（≈9s 仍连不上）才算真出错。
        if (!hadConnectedRef.current && failedAttempts >= 3) setError(tRef.current("chat.connectionError"));
      };
      const consumeMessage = async (ev: MessageEvent) => {
      let f: any;
      try {
        f = await nativeFrames.accept(JSON.parse(ev.data));
        if (!f || wsRef.current !== ws) return;
        if (fixedKey && f.type === "event" && f.payload?.sessionKey && f.payload.sessionKey !== fixedKey
          && !subagentActivity.relatedKeys(fixedKey).includes(f.payload.sessionKey)) return;
      } catch {
        return;
      }
      if (f.type === "event" && ["chat", "agent", "session.tool", "session.message"].includes(f.event)
        && subagentActivity.event(f.event, f.payload)) {
        if ((f.event === "chat" && ["final", "error", "aborted"].includes(f.payload?.state))
          || (f.event === "agent" && f.payload?.stream === "lifecycle")) {
          if (sessionsRefreshTimerRef.current) clearTimeout(sessionsRefreshTimerRef.current);
          sessionsRefreshTimerRef.current = setTimeout(() => {
            sessionsRefreshTimerRef.current = null;
            void refreshSessions().catch(() => {});
          }, 150);
        }
        return;
      }
      const terminalObservation = observedChatTerminal(f,
        observedRunBySessionRef.current.get(f.payload?.sessionKey));
      if (terminalObservation) {
        if (f.event === "sessions.changed") {
          if (sessionsRefreshTimerRef.current) clearTimeout(sessionsRefreshTimerRef.current);
          sessionsRefreshTimerRef.current = setTimeout(() => {
            sessionsRefreshTimerRef.current = null;
            void refreshSessions().catch(() => {});
          }, 150);
        }
        // Reuse the ordinary terminal handler, including exact durable send
        // verification. Closing the animation must not authorize a replay.
        f = terminalObservation;
      }
      if (f.type === "res" && f.id != null) {
        const p = takePendingRpc(pending.current, String(f.id), ws);
        if (!p) return;
        if (f.ok === false) {
          const storageFull = f.error?.systemIssue === "STORAGE_FULL";
          if (storageFull) publishSystemIssue("STORAGE_FULL");
          p.reject(Object.assign(new Error(storageFull ? tRef.current("common.diskFull") : f.error?.message || tRef.current("chat.requestFailed")), {
            ...(typeof f.error?.code === "string" ? { code: f.error.code } : {}),
            ...(f.error?.admissionAccepted === false ? { admissionAccepted: false } : {}),
            ...(f.error?.receiptUncertain === true ? { receiptUncertain: true } : {}),
            ...(f.error?.requestNotSent === true ? { requestNotSent: true } : {}),
          }));
        } else p.resolve(f);
        return;
      }
      if (f.type === "event" && f.event === "gateway.ready") {
        const contract = f.payload?.degraded === true ? null : normalizeGatewayContract(f.payload);
        gatewayContractRef.current = contract;
        subagentActivity.connect(contract?.features.methods ?? null);
        execApprovals.connect(contract);
        setGatewayContract(contract);
        return;
      }
      if (f.type === "event" && ["exec.approval.requested", "exec.approval.resolved"].includes(f.event)) {
        execApprovals.event(f.event, f.payload);
        return;
      }
      if (
        f.type === "event"
        && f.event === "question.requested"
        && gatewaySupportsQuestions(gatewayContractRef.current)
      ) {
        const prompt = normalizeOpenClawQuestionPrompt(f.payload);
        if (!prompt?.sessionKey) return;
        questionEventEpochRef.current += 1;
        const entries = pendingPromptsRef.current.get(prompt.sessionKey) ?? [];
        replacePendingPrompts(prompt.sessionKey, [
          ...entries.filter((entry: any) => !isOpenClawQuestionPrompt(entry) || entry.id !== prompt.id),
          prompt,
        ]);
        // Questions, especially secrets, are transient control-plane state. Do
        // not feed them into the timeline, toast, console, or browser storage.
        renderLiveStateForSession(prompt.sessionKey);
        return;
      }
      if (
        f.type === "event"
        && f.event === "question.resolved"
        && gatewaySupportsQuestions(gatewayContractRef.current)
        && typeof f.payload?.id === "string"
        && (f.payload?.status === "answered" || f.payload?.status === "cancelled" || f.payload?.status === "expired")
      ) {
        questionEventEpochRef.current += 1;
        let changedActive = false;
        for (const [sessionKey, entries] of pendingPromptsRef.current) {
          const next = entries.filter((entry: any) => !isOpenClawQuestionPrompt(entry) || entry.id !== f.payload.id);
          if (next.length === entries.length) continue;
          replacePendingPrompts(sessionKey, next);
          if (activeKeyRef.current && subagentActivity.relatedKeys(activeKeyRef.current).includes(sessionKey)) changedActive = true;
        }
        if (changedActive && activeKeyRef.current) renderLiveStateForSession(activeKeyRef.current);
        return;
      }
      if (
        f.type === "event"
        && f.event === "progressCard.changed"
        && gatewaySupportsProgressCards(gatewayContractRef.current)
        && typeof f.payload?.sessionKey === "string"
      ) {
        const progressSessionKey = f.payload.sessionKey;
        const eventEpoch = (progressEventEpochRef.current.get(progressSessionKey) ?? 0) + 1;
        progressEventEpochRef.current.set(progressSessionKey, eventEpoch);
        if (f.payload.revision === null) {
          // A notification is only a refresh hint. Keep a local dismissal until
          // a current read confirms removal, even if a null event arrives late.
          void refreshOpenClawProgressCard(progressSessionKey, undefined, eventEpoch);
        } else if (Number.isInteger(f.payload.revision) && f.payload.revision >= 1) {
          void refreshOpenClawProgressCard(progressSessionKey, f.payload.revision, eventEpoch);
        }
        return;
      }
      if (f.type === "event" && shouldRefreshSessionBoardEvent(
        gatewayContractRef.current?.features.events ?? [],
        f.event,
        f.payload?.sessionKey,
        activeKeyRef.current,
      )) {
        const currentKey = activeKeyRef.current;
        if (currentKey && agentOf(f.payload.sessionKey) === agentOf(currentKey)) {
          // The event carries only a revision, not a snapshot. Freeze writes
          // immediately and invalidate any older board.get before it can clear
          // stale state or briefly remount an obsolete HTML document.
          sessionBoardProbeEpochRef.current += 1;
          setSessionBoardLoading(false);
          sessionBoardStaleRef.current = true;
          setSessionBoardStale(true);
          if (!sessionBoardRefreshTimerRef.current) {
            sessionBoardRefreshTimerRef.current = setTimeout(() => {
              sessionBoardRefreshTimerRef.current = null;
              if (activeKeyRef.current === currentKey) setSessionBoardReload((value: any) => value + 1);
            }, 80);
          }
        }
        return;
      }
      // M7b.1 intentionally defers board.command: applying remote dock/focus commands
      // needs the ticketed board host and an explicit UI mapping, neither exists yet.
      if (
        f.type === "event"
        && typeof f.event === "string"
        && gatewayAdvertises(gatewayContractRef.current, "events", f.event)
        && /^workboard(?:\.|$).*changed$/.test(f.event)
      ) {
        window.dispatchEvent(new CustomEvent("shoggoth:surface-changed", {
          detail: { surface: "kanban", event: f.event, payload: f.payload },
        }));
        return;
      }
      if (f.type === "event" && f.event === "group.changed") {
        if (typeof f.payload?.groupId === "string") emitGroupChanged(f.payload.groupId);
        return;
      }
      if (f.type === "event" && f.event === "sessions.changed") {
        if (sessionsRefreshTimerRef.current) clearTimeout(sessionsRefreshTimerRef.current);
        sessionsRefreshTimerRef.current = setTimeout(() => {
          sessionsRefreshTimerRef.current = null;
          void refreshSessions().catch(() => {});
        }, 150);
        return;
      }
      if (f.type === "event" && f.event === "background.tasks.changed") {
        const key = f.payload?.sessionKey;
        if (typeof key !== "string") return;
        setBackgroundApprovalRevision((value: any) => value + 1);
        if (key === activeKeyRef.current) {
          setBackgroundRevision((value: any) => value + 1);
          // A report may have been posted into this chat.
          void loadHistory(key, { refresh: true });
        }
        return;
      }
      if (f.type === "event" && f.event === "background.tasks.approvals.changed") {
        setBackgroundApprovalRevision((value: any) => value + 1);
        return;
      }
      if (f.type === "event" && f.event === "agents.changed") {
        // Service 恢复不一定重连 Proxy，也不一定产生 group.changed。
        if (activeGroupIdRef.current) emitGroupChanged(activeGroupIdRef.current);
        else if (!fixedKey) void refreshGroupChats();
        // Backend topology changed: the proxy emits this when the gateway goes
        // degraded / comes back, and when a slow backend (Hermes) finishes
        // starting. Re-pull the list so agents appear/disappear without a reload.
        void refreshSessions().catch(() => {});
        setBackgroundApprovalRevision((value: any) => value + 1);
        // A Service can recover without closing this Proxy socket. Recheck
        // durable originals after an earlier lookup failed during its restart.
        void verifyPendingTrackedSends();
        // 启动竞态自愈：Hermes 后端就绪前发出的 chat.history 会落进上游兜底而失败，横幅
        // 停在残留错误上。backend.ready 广播的这条事件说明归属表已就绪 —— 若仍挂着错误就
        // 重试一次，让横幅自动消失，不必等用户手点「重新加载」。
        if (historyErrorRef.current && activeKeyRef.current) {
          chatHistoryController.markNeedsRevalidate(activeKeyRef.current);
        } else if (activeKeyRef.current && historyPager.current?.provisional && historyPager.current.key === activeKeyRef.current) {
          chatHistoryController.markNeedsRevalidate(activeKeyRef.current);
          void loadHistory(activeKeyRef.current, { refresh: true });
        }
        // 后端就绪 → 重取聊天面能力：启动竞态里首个打开的 agent 那次拉取多半失败，
        // 不重取的话 composer 会一直停在 image-only（真机症状：打开就选中的那个
        // agent 只能选图片，切走再切回才恢复）。
        setCapsEpoch((n: any) => n + 1);
        setRuntimeModelsEpoch((n: any) => n + 1);
        // 同时复查连通状态：分批启动的后端刚从 starting 翻成 connected，靠这次探测
        // 让灰点立刻转绿，不必等 15s 轮询。
        void refreshStatusRef.current?.();
        return;
      }
      if (f.type === "event" && f.event === "watch.interaction") {
        const { sessionKey, runId, state, prompt, requestId } = f.payload ?? {};
        if (typeof sessionKey !== "string" || typeof runId !== "string") return;
        if (state === "prompt" && prompt?.version === 1 && prompt.runId === runId
          && typeof prompt.requestId === "string" && Array.isArray(prompt.fields)) {
          const id = JSON.stringify([sessionKey, runId, prompt.requestId]);
          setWatchPrompts((entries: any[]) => [...entries.filter(entry => entry.id !== id), { ...prompt, sessionKey, id }]);
        } else if (state === "promptExpire" && typeof requestId === "string") {
          const id = JSON.stringify([sessionKey, runId, requestId]);
          setWatchPrompts((entries: any[]) => entries.filter(entry => entry.id !== id));
        }
        return;
      }
      if (f.type === "event" && f.event === "chat.operation.accepted") {
        const { sessionKey: key, runId } = f.payload || {};
        const pending = readPendingTrackedSends().find(entry => entry.key === key && entry.idem === runId
          && !entry.selection?.length
          && (!entry.backendId || usesChatOperationKind(chatBackendDescriptorsRef.current, entry.backendId)));
        // Receipt recovery must not replace the live run with the id of an
        // ordinary input queued behind it. Only a retained original is observed.
        if (pending && usesChatOperationKind(chatBackendDescriptorsRef.current, backendOfSession(key))) {
          acceptTrackedSend(key, runId);
          void verifyPendingTrackedSends(key);
        }
        return;
      }
      if (f.type === "event" && f.event === "chat") {
        const p = f.payload || {};
        const sk: string | undefined = p.sessionKey;
        const skBackend = sk ? backendOfSession(sk) : "";
        const skAuthoritative = sk ? supportsAuthoritativeOperationRecovery(chatBackendDescriptorsRef.current, skBackend) : false;
        const skUsesOperationKind = sk ? usesChatOperationKind(chatBackendDescriptorsRef.current, skBackend) : false;
        if (sk && p.state === "status" && p.statusKind === "needs_verification" && skAuthoritative) {
          const original = readPendingTrackedSends().find(entry => entry.key === sk);
          // History observers can fail after a send has settled. An observation
          // failure cannot start a new turn or transfer uncertainty to a later send.
          if ((!original && !inFlightRef.current.has(sk))
            || (original && p.runId && p.runId !== original.idem)) return;
        }
        const nativeRunId = p.message?.shoggoth?.nativeUiVersion === 1
          && typeof p.message.shoggoth.runId === "string" ? p.message.shoggoth.runId
          : sk && (p.state === "status" || p.state === "error") && typeof p.nativeRunId === "string"
            && (sessionSupportsDurableStop(sk) || typeof p.steer === "boolean")
            ? p.nativeRunId : undefined;
        const isActive = sk === activeKeyRef.current;
        if (sk && nativeRunId && ["status", "delta", "interim"].includes(p.state)) {
          observedNativeRunBySessionRef.current.set(sk, nativeRunId);
          if (p.state === "status" && p.statusKind === "running" && typeof p.steer === "boolean") {
            steerBySessionRef.current.set(sk, { runId: nativeRunId, steer: p.steer });
          }
        }
        if (sk && ["final", "error", "aborted"].includes(p.state) && p.receiptUncertain !== true) {
          const target = nativeStopsRef.current.get(sk);
          if (target && (target.runId ? target.runId === nativeRunId || !nativeRunId
            : target.idempotencyKey === p.runId || !p.runId)) void requestNativeStop(target, true);
          if (nativeRunId && observedNativeRunBySessionRef.current.get(sk) === nativeRunId) {
            observedNativeRunBySessionRef.current.delete(sk);
          }
        }
        if (sk && typeof p.runId === "string"
          && ["accepted", "delta", "interim", "thinking", "plan", "prompt"].includes(p.state)) {
          observedRunBySessionRef.current.set(sk, p.runId);
        }
        let recoveryDraftRestored = false;
        const trackedEvent = sk && typeof p.runId === "string"
          ? readPendingTrackedSends().find(entry => entry.key === sk && entry.idem === p.runId) : undefined;
        // An exact operation id cannot let another backend/Agent consume its
        // draft or turn a foreign rejection into a resendable original input.
        if (trackedEvent && sk && ((trackedEvent.backendId && trackedEvent.backendId !== backendOfSession(sk))
          || (p.agentId !== undefined && p.agentId !== agentOf(sk))
          || (p.backendId !== undefined && p.backendId !== (trackedEvent.backendId || backendOfSession(sk))))) return;
        if (sk && typeof p.runId === "string" && ["final", "error", "aborted"].includes(p.state)
          && p.receiptUncertain !== true
          && (p.backendId === undefined || p.backendId === backendOfSession(sk))
          && (p.agentId === undefined || p.agentId === agentOf(sk))) {
          const statsKey = `${sk}\0${p.runId}`;
          // Native successful runs expose their execution runtime in the exact
          // operation lookup already performed by the existing send observer.
          if (!(p.state === "final" && trackedEvent && chatBackendDescriptorsRef.current.get(backendOfSession(sk))?.surfaces.agentHarness)) {
            const telemetry = telemetrySends.get(statsKey) ?? restoreChatTelemetryOperation(
              trackedEvent && pendingChatSendStore.telemetryId(trackedEvent.idem));
            if (telemetry) {
              telemetrySends.delete(statsKey);
              if (p.state === "final") telemetry.finish("success", undefined, {
                runtimeType: "unknown", ...telemetryModel(p.message?.provider ?? p.message?.modelProvider, p.message?.model),
              });
              else telemetry.finish(p.state === "aborted" ? "canceled" : "error", p.errorCode);
            }
          }
        }
        if (sk && skUsesOperationKind && ["final", "error", "aborted"].includes(p.state)) {
          openclawPreamblesRef.current.finish(sk, p.runId);
        }
        if (sk && typeof p.runId === "string" && p.state === "accepted") {
          timelineFeed(sk, { kind: "accepted" }, nativeRunId);
          const matched = acceptTrackedSend(sk, p.runId);
          if (matched && runStatusBySessionRef.current.get(sk) === "needs_verification") {
            void verifyPendingTrackedSends(sk);
          }
          if (matched && runStatusBySessionRef.current.get(sk) !== "needs_verification") setVerificationKeys((previous: any) => {
            if (!previous.has(sk)) return previous;
            const next = new Set(previous); next.delete(sk); return next;
          });
        }
        if (sk && ["final", "error", "aborted"].includes(p.state)
          && (hasPendingTrackedSend(sk) || (skAuthoritative && p.receiptUncertain !== true))) {
          const tracked = readPendingTrackedSends().find(entry => entry.key === sk && entry.idem === p.runId);
          const rejected = p.state === "error" && isExplicitChatSendRejection({
            code: p.errorCode, admissionAccepted: p.admissionAccepted, receiptUncertain: p.receiptUncertain,
          });
          if (tracked?.backendId && tracked.backendId === backendOfSession(sk)
            && (p.agentId === undefined || p.agentId === agentOf(sk))
            && (p.backendId === undefined || p.backendId === tracked.backendId)
            && !(rejected && !tracked.accepted)) {
            pendingChatSendStore.observeTerminal(sk, tracked.idem, tracked.backendId);
            const previous = terminalObservedSendRef.current.get(sk);
            if (!previous || previous.operationId !== tracked.idem || previous.backendId !== tracked.backendId) {
              if (previous?.timer) clearTimeout(previous.timer);
              terminalObservedSendRef.current.set(sk, { operationId: tracked.idem, backendId: tracked.backendId,
                agentId: agentOf(sk), attempts: 0, timer: null });
            }
            // Fence earlier running lookups before this authenticated event.
            sendObservationEpochRef.current.set(sk, (sendObservationEpochRef.current.get(sk) ?? 0) + 1);
          }
          if (tracked && rejected && !tracked.accepted) {
            const pendingStop = nativeStopsRef.current.get(sk);
            if (pendingStop?.idempotencyKey === tracked.idem && pendingStop.backendId === backendOfSession(sk)) clearNativeStop(pendingStop);
            forgetPendingTrackedSend(sk, tracked.idem);
            recoveryDraftRestored = restoreRejectedSend(tracked.idem, sk);
          } // Accepted execution errors still require the original durable operation lookup.
          if (hasPendingTrackedSend(sk)) {
            setVerificationKeys((previous: any) => new Set(previous).add(sk));
            void verifyPendingTrackedSends(sk);
          } else setVerificationKeys((previous: any) => {
            if (!previous.has(sk)) return previous;
            const next = new Set(previous); next.delete(sk); return next;
          });
        }
        if (sk) {
          if (p.state === "status" && typeof p.statusKind === "string") {
            // Compaction/recall are activity phases inside the same Run. Keep
            // its last lifecycle state so an already running, steerable turn
            // still receives new input through chat.steer during these phases.
            if (!["compacting", "compacted", "recalling", "recalled"].includes(p.statusKind))
              runStatusBySessionRef.current.set(sk, p.statusKind);
            if (p.statusKind === "needs_verification") {
              // A session watcher has no operation identity. Its failure does
              // not supersede an exact native lookup already on its way back.
              if (p.runId || !skAuthoritative) {
                sendObservationEpochRef.current.set(sk, (sendObservationEpochRef.current.get(sk) ?? 0) + 1);
              }
              setVerificationKeys((previous: any) => new Set(previous).add(sk));
            } else if (p.statusKind !== "reconnecting" && !hasPendingTrackedSend(sk)) {
              setVerificationKeys((previous: any) => {
                if (!previous.has(sk)) return previous;
                const next = new Set(previous); next.delete(sk); return next;
              });
            }
          } else if (["delta", "interim", "thinking", "plan"].includes(p.state)
            && !chatPromptAttentionOf(pendingPromptsRef.current.get(sk) ?? [])) {
            runStatusBySessionRef.current.set(sk, "running");
          } else if (p.state === "prompt") {
            runStatusBySessionRef.current.set(
              sk,
              ["approval", "runtime_approval", "product_confirmation"].includes(p.prompt?.kind)
                ? "waiting_approval" : "waiting_input",
            );
          } else if (["final", "error", "aborted"].includes(p.state)) {
            runStatusBySessionRef.current.delete(sk);
          }
        }
        if (sk) setRunWaitBySession((previous: any) => {
          const timeline = liveTimelinesRef.current.get(sk);
          const hasOutput = (timeline && ["done", "error"].includes(timeline.status))
            || timeline?.steps.some((step: any) => ["tool", "prompt"].includes(step.kind)
              || (step.kind === "plan" && !!step.planEntries?.length)
              || (["thinking", "text", "final"].includes(step.kind) && !!step.text?.trim()))
            || (["delta", "interim"].includes(p.state) && !!(contentToText(p.message?.content) || contentToText(p.message)).trim())
            || (p.state === "thinking" && !!p.thinking?.trim())
            || (p.state === "plan" && !!p.plan?.length);
          const wait = updateChatRunWait(previous[sk], p, !!hasOutput);
          if (wait === previous[sk]) return previous;
          if (wait) return { ...previous, [sk]: wait };
          const next = { ...previous }; delete next[sk]; return next;
        });
        if (sk && isLiveChatState(p.state, p.statusKind)) markInFlight(sk, true);
        if (sk && p.state === "status" && p.statusKind === "idle") {
          // A successful session observation clears stale generation UI. The
          // original pending operation still guards sends inside markInFlight.
          markInFlight(sk, false);
          if (isActive && !inFlightRef.current.has(sk)) setSending(false);
          if (terminalObservation && !inFlightRef.current.has(sk)) {
            liveToolsRef.current.delete(sk);
            pendingThinkingRef.current.delete(sk);
            const durableProgress = progressCardsRef.current.get(sk);
            if (durableProgress) pendingPlanRef.current.set(sk, progressCardPlan(durableProgress));
            else pendingPlanRef.current.delete(sk);
            replacePendingPrompts(sk, []);
            liveTextRef.current.delete(sk);
            steerTextBaselineRef.current.delete(sk);
            if (isActive) {
              setMessages(settlePendingAssistant);
              void loadHistory(sk, { refresh: true });
            }
          }
          // Idle is an observation hint, not proof that a particular send ended.
          if (hasPendingTrackedSend(sk)) void verifyPendingTrackedSends(sk);
        }
        if (sk) {
          // a real reply is arriving → cancel any slash-command watchdog for this session
          const wd = slashWatchdogRef.current.get(sk);
          if (wd) {
            clearTimeout(wd);
            slashWatchdogRef.current.delete(sk);
          }
        }
        if (p.state === "delta") {
          const full = contentToText(p.message?.content) || contentToText(p.message);
          // Unclassified text can still be sealed as commentary by a later interim event.
          const finalReply = p.replyPhase === "final_answer" && full.trim() ? true
            : p.replyPhase === "commentary" ? false : undefined;
          const nativeUi = p.message?.shoggoth?.nativeUiVersion === 1
            && p.message?.content?.some?.((part: { inspirationCitations?: unknown }) => normalizeNativePagePart(part)
              || inspirationCitations(part?.inspirationCitations).length);
          if (nativeUi) {
            for (const part of p.message.content) {
              if (sk && part?.type === "text" && part.activity === true && typeof part.segmentId === "string" && typeof part.text === "string")
                timelineFeed(sk, { kind: "progress", text: part.text, activityId: part.segmentId }, nativeRunId);
            }
            if (sk) updateSessionMessages(sk, (prev: any) => applyNativeUiDelta(prev, p.message,
              (sk && liveToolsRef.current.get(sk)) || [], (sk && pendingThinkingRef.current.get(sk)) || "",
              (sk && pendingPlanRef.current.get(sk)) || [], (sk && displayPromptsFor(sk)) || [], finalReply));
            return;
          }
          if (sk) timelineFeed(sk, { kind: "delta", text: full }, nativeRunId);
          const projected = sk
            ? projectSteeredLiveText(
                liveTextRef.current.get(sk) || "",
                full,
                steerTextBaselineRef.current.get(sk),
              )
            : { accumulated: full, visible: full };
          if (sk) liveTextRef.current.set(sk, projected.accumulated);
          if (sk)
            updateSessionMessages(sk, (prev: any) =>
              applyDelta(
                prev,
                projected.visible,
                (sk && liveToolsRef.current.get(sk)) || [],
                (sk && pendingThinkingRef.current.get(sk)) || "",
                (sk && pendingPlanRef.current.get(sk)) || [],
                (sk && displayPromptsFor(sk)) || [],
                canvasPartsFromContent(p.message?.content ?? p.message),
                projected.visible.trim() ? finalReply : undefined,
              ),
            );
        } else if (p.state === "interim") {
          // 中场封段（Hermes 网关 message.interim）：当前 pending 气泡定稿成一条
          // 完整消息（工具卡/思考随之落定），再开新的 pending 继续接本轮余下的流。
          if (sk) {
            const full = contentToText(p.message?.content) || contentToText(p.message);
            const wasSteered = steerTextBaselineRef.current.has(sk);
            const projected = projectSteeredLiveText(
              liveTextRef.current.get(sk) || "",
              full,
              steerTextBaselineRef.current.get(sk),
            );
            const progress = p.message?.content?.find?.((part: any) => part?.type === "text" && part.activity === true);
            timelineFeed(sk, { kind: "interim", text: projected.visible,
              ...(progress ? { activity: true, activityId: progress.segmentId } : {}) }, nativeRunId);
            liveToolsRef.current.delete(sk);
            pendingThinkingRef.current.delete(sk);
            const interimActivityId = liveTimelinesRef.current.get(sk)?.activityId;
            updateSessionMessages(sk, (prev: any) => [
              ...finalizeAssistant(prev, p.message, wasSteered ? projected.visible : undefined, true, false, { interim: { activityId: interimActivityId } }),
              { role: "assistant", parts: [{ type: "text", text: "" }], pending: true },
            ]);
            // Commentary/interim seals the current runtime text item. The next
            // item starts a fresh accumulator and no longer needs the steer cut.
            liveTextRef.current.delete(sk);
            steerTextBaselineRef.current.delete(sk);
          }
        } else if (p.state === "status") {
          // 压缩归入当前会话的实时动态；纯 status 流也要创建/刷新 pending 气泡。
          if (sk && typeof p.statusKind === "string" && p.statusKind !== "idle") {
            timelineFeed(sk, { kind: "status", status: { kind: p.statusKind, text: typeof p.text === "string" ? p.text : undefined } }, nativeRunId);
            renderLiveStateForSession(sk);
          }
        } else if (p.state === "prompt") {
          // agent 阻塞等待用户回应（审批/澄清/sudo/密钥）→ pending 气泡上出交互卡。
          if (sk && p.prompt && typeof p.prompt === "object") {
            const arr = (pendingPromptsRef.current.get(sk) ?? []).slice();
            const prompt = p.prompt as Omit<ChatPromptEntry, "id">;
            const known = typeof prompt.requestId === "string"
              && arr.some((entry: any) => entry.requestId === prompt.requestId);
            if (!known) timelineFeed(sk, { kind: "prompt", prompt });
            const nextPrompts = upsertPromptEntry(arr, {
              ...prompt,
              id: `p${Date.now()}-${arr.length}`,
            });
            replacePendingPrompts(sk, nextPrompts);
            updateSessionMessages(sk, (prev: any) =>
              applyToolStream(prev, liveToolsRef.current.get(sk) || [], pendingThinkingRef.current.get(sk) || "", pendingPlanRef.current.get(sk) || [], nextPrompts),
            );
          }
        } else if (p.state === "promptExpire") {
          if (sk && typeof p.requestId === "string") {
            timelineFeed(sk, { kind: "promptExpire", requestId: p.requestId });
            const arr = (pendingPromptsRef.current.get(sk) ?? []).filter((e: any) => e.requestId !== p.requestId);
            replacePendingPrompts(sk, arr);
            updateSessionMessages(sk, (prev: any) =>
              applyToolStream(prev, liveToolsRef.current.get(sk) || [], pendingThinkingRef.current.get(sk) || "", pendingPlanRef.current.get(sk) || [], arr),
            );
          }
        } else if (p.state === "thinking") {
          // Streamed reasoning (Hermes). Accumulate + re-render the pending bubble's
          // thinking part live; the final history reload then owns the settled card.
          if (sk && typeof p.thinking === "string") {
            timelineFeed(sk, { kind: "thinking", text: p.thinking });
            pendingThinkingRef.current.set(sk, p.thinking);
            updateSessionMessages(sk, (prev: any) => applyToolStream(prev, liveToolsRef.current.get(sk) || [], p.thinking, pendingPlanRef.current.get(sk) || [], displayPromptsFor(sk)));
          }
        } else if (p.state === "plan") {
          // All backends use the same plan dock; tool/thinking visibility is independent.
          if (sk && Array.isArray(p.plan)) {
            if (!p.plan.length) restoreDismissedPlan(sk, "turn");
            timelineFeed(sk, { kind: "plan", entries: p.plan });
            pendingPlanRef.current.set(sk, p.plan);
            updateSessionMessages(sk, (prev: any) => applyToolStream(prev, liveToolsRef.current.get(sk) || [], pendingThinkingRef.current.get(sk) || "", p.plan, displayPromptsFor(sk)));
          }
        } else if (p.state === "final" && p.outputDisposition === "silent") {
          // A completed background check owns no user-visible reply. Clear its
          // transient state without advancing activity/preview/unread clocks.
          if (sk) {
            markInFlight(sk, false);
            liveToolsRef.current.delete(sk);
            pendingThinkingRef.current.delete(sk);
            pendingPlanRef.current.delete(sk);
            liveTimelinesRef.current.delete(sk);
            liveTextRef.current.delete(sk);
            steerTextBaselineRef.current.delete(sk);
            replacePendingPrompts(sk, []);
            reloadOnFinalRef.current.delete(sk);
            updateSessionMessages(sk, (prev: any) => prev.filter((message: any) => !message.pending));
            if (isActive) {
              setSending(false);
              void loadHistory(sk, { refresh: true });
            }
          }
        } else if (p.state === "final") {
          const fullFinalText = contentToText(p.message?.content) || contentToText(p.message) || "";
          const wasSteered = !!sk && steerTextBaselineRef.current.has(sk);
          const projectedFinal = sk
            ? projectSteeredLiveText(
                liveTextRef.current.get(sk) || "",
                fullFinalText,
                steerTextBaselineRef.current.get(sk),
              )
            : { accumulated: fullFinalText, visible: fullFinalText };
          if (sk) {
            markInFlight(sk, false);
            liveToolsRef.current.delete(sk); // turn done → history (via the reload below) owns the tool cards
            pendingThinkingRef.current.delete(sk);
            const durableProgress = progressCardsRef.current.get(sk);
            if (durableProgress) pendingPlanRef.current.set(sk, progressCardPlan(durableProgress));
            else pendingPlanRef.current.delete(sk);
            replacePendingPrompts(sk, []);
            const finishedAt = Date.now();
            bumpSession(sk, finishedAt); // reply finished → float this agent to the top
            rememberChosen(sk); // 完成的回复 = 新消息 → 该 agent 行跟随这个会话
            const finalText = fullFinalText;
            const content = p.message?.content ?? p.message;
            const isRealReply = !isHeartbeatAckText(finalText) || canvasPartsFromContent(content).length > 0
              || (Array.isArray(content) ? content.some(publishedHtmlAttachment) : !!publishedHtmlAttachment(content));
            // Final/session.message timestamps can be proxy emission times. bumpSession
            // schedules an authority probe; only chat.history advances unread watermarks.
            // bumpSession 只推进 updatedAt，而行时间/排序的口径早已换成 realTimes/previewTimes
            // （updatedAt 只是冷启动兜底）。深扫探针按 key 去重、成功后永不重扫，所以一个扫过的
            // 非活跃 agent 收到真实回复后：红点亮起，行时间却仍显示「5 小时前」，位置也不上浮。
            // 这里把真实回复同样写穿三处记账，和 loadHistory / 探针保持一个口径。
            if (isRealReply) {
              advanceRealActivity(sk, finishedAt);
              setPreviewTimes((prev: any) => ({ ...prev, [sk]: finishedAt }));
              if (finalText) setPreviews((prev: any) => ({ ...prev, [sk]: finalText }));
            }
            // Hermes final 带上下文占用三元组 → 就地更新输入框里的用量与模型，
            // 不等下一次全量列表刷新（OpenClaw final 无 usage，等价 no-op）。
            const fu = (p.message?.usage ?? {}) as Usage;
            timelineFeed(sk, {
              kind: "final",
              text: finalText,
              meta: { usage: fu, model: typeof p.message?.model === "string" ? p.message.model : undefined },
            }, nativeRunId, finishedAt);
            if (fu.contextMax || fu.contextUsed) {
              setSessions((prev: any) =>
                prev.map((s: any) =>
                  s.key === sk
                    ? {
                        ...s,
                        ...(fu.contextMax ? { contextTokens: fu.contextMax } : {}),
                        ...(fu.contextUsed ? { totalTokens: fu.contextUsed, totalTokensFresh: true } : {}),
                        ...(typeof p.message?.model === "string" && p.message.model ? { model: p.message.model } : {}),
                      }
                    : s,
                ),
              );
            }
            // Turn-complete 合并刷新（300ms）：新会话行/自动命名标题随之出现。
            if (sessionsRefreshTimerRef.current) clearTimeout(sessionsRefreshTimerRef.current);
            sessionsRefreshTimerRef.current = setTimeout(() => {
              sessionsRefreshTimerRef.current = null;
              void refreshSessions().catch(() => {});
            }, 300);
            liveTextRef.current.delete(sk);
            steerTextBaselineRef.current.delete(sk);
          }
          if (sk) updateSessionMessages(sk, (prev: any) => {
            const code = nativeRunId && chatRecoveryCode(p.message?.errorCode);
            const guided = code && typeof p.message.errorMessage === "string";
            const finished = finalizeAssistant(prev, guided ? { ...p.message, errorMessage: undefined } : p.message,
              wasSteered ? projectedFinal.visible : undefined, true, true, { timing: liveTimelinesRef.current.get(sk)?.timing });
            if (!guided || finished.some(item => item.role === "system" && item.nativeRunId === nativeRunId && item.errorCode === code)) return finished;
            return [...finished, { role: "system", nativeRunId, idempotencyKey: p.runId, errorCode: code,
              errPrefix: "chat.errorPrefix", parts: [{ type: "text", text: p.message.errorMessage }] }];
          });
          if (isActive) {
            if (sk && progressCardsRef.current.has(sk)) renderLiveStateForSession(sk);
            setSending(false);
          }
          // Reasoning/thinking blocks are persisted to the transcript but NOT streamed in
          // the chat events (verified live: delta+final carry only the answer text), so they
          // never render during the turn — they only appeared after an agent-switch reload
          // re-ran normalize. Re-fetch the canonical history on final (the SAME loadHistory
          // the session switch uses) so a completed turn shows its Reasoning card (+ any other
          // history-only parts) in place, no switch needed. The gateway persists the transcript
          // before broadcasting final (append-then-broadcast), so history already has this turn.
          // Also subsumes the /new|/reset resync that reloadOnFinalRef did.
          if (sk && (isActive || reloadOnFinalRef.current.has(sk))) {
            reloadOnFinalRef.current.delete(sk);
            void loadHistory(sk, { refresh: true });
          }
        } else if (p.state === "error") {
          if (sk) {
            timelineFeed(sk, { kind: "error", message: typeof p.errorMessage === "string" ? p.errorMessage : "" });
            markInFlight(sk, hasPendingTrackedSend(sk));
            liveToolsRef.current.delete(sk);
            pendingThinkingRef.current.delete(sk);
            const durableProgress = progressCardsRef.current.get(sk);
            if (durableProgress) pendingPlanRef.current.set(sk, progressCardPlan(durableProgress));
            else pendingPlanRef.current.delete(sk);
            replacePendingPrompts(sk, []);
            liveTextRef.current.delete(sk);
            steerTextBaselineRef.current.delete(sk);
          }
          // Store the RAW gateway error; render-time wraps it with errPrefix +
          // translateGatewayError so the bubble follows live language switches.
          if (sk) updateSessionMessages(sk, (prev: any) => [
            ...settlePendingAssistant(prev, p.errorCode?.startsWith("PRODUCT_COMPACTION_") ? undefined : liveTimelinesRef.current.get(sk)?.steps),
            { role: "system", nativeRunId, idempotencyKey: p.runId, recoveryDraftRestored, parts: [{ type: "text", text: p.errorMessage || "" }],
              errorCode: p.errorCode, requiredInputTokens: knownInputEstimate(p.requiredInputTokens),
              ...taskTerminalDisplay(p.errorCode) },
          ]);
          if (isActive) {
            if (sk && progressCardsRef.current.has(sk)) renderLiveStateForSession(sk);
            setSending(false);
            if (sk && (p.errorCode === "PRODUCT_COMPACTION_TIMEOUT" || chatRecoveryCode(p.errorCode, true))) {
              void loadHistory(sk, { refresh: true });
            }
          }
        } else if (p.state === "aborted") {
          // R339/S3:此前 aborted 整帧被丢弃,pending 气泡悬空等 session.message 兜底。
          // 按「终止版 final」处理:落定局部文本(线上 message 只在有缓冲文本时存在)、
          // 清 in-flight、重载历史;时间线把仍在跑的步骤收敛为「中断」。
          if (sk) {
            timelineFeed(sk, { kind: "aborted", message: typeof p.errorMessage === "string" && p.errorMessage ? p.errorMessage : undefined }, nativeRunId);
            markInFlight(sk, false);
            liveToolsRef.current.delete(sk);
            pendingThinkingRef.current.delete(sk);
            const durableProgress = progressCardsRef.current.get(sk);
            if (durableProgress) pendingPlanRef.current.set(sk, progressCardPlan(durableProgress));
            else pendingPlanRef.current.delete(sk);
            replacePendingPrompts(sk, []);
          }
          if (sk) {
            const full = contentToText(p.message?.content) || contentToText(p.message) || "";
            const wasSteered = !!sk && steerTextBaselineRef.current.has(sk);
            const projected = sk
              ? projectSteeredLiveText(
                  liveTextRef.current.get(sk) || "",
                  full,
                  steerTextBaselineRef.current.get(sk),
                )
              : { accumulated: full, visible: full };
            updateSessionMessages(sk, (prev: any) => (p.message
              ? finalizeAssistant(prev, p.message, wasSteered ? projected.visible : undefined, true)
              : settlePendingAssistant(prev, liveTimelinesRef.current.get(sk)?.steps, nativeRunId)));
          }
          if (isActive) {
            if (sk && progressCardsRef.current.has(sk)) renderLiveStateForSession(sk);
            setSending(false);
          }
          if (sk) {
            liveTextRef.current.delete(sk);
            steerTextBaselineRef.current.delete(sk);
          }
          if (sk && (isActive || reloadOnFinalRef.current.has(sk))) {
            reloadOnFinalRef.current.delete(sk);
            void loadHistory(sk, { refresh: true });
          }
        }
        return;
      }
      // Live tool cards: the gateway streams tool lifecycle on `agent`(stream:"tool")
      // and the session-scoped `session.tool` event — NOT on the `chat` stream. Track
      // each call by toolCallId and attach cards to the in-flight assistant bubble so
      // tools render as they run (start → result). The `final` reload-on-final then
      // replaces them with the canonical history render. (Reasoning is never streamed,
      // so there's nothing live to show for it — it arrives only with the final message.)
      if (f.type === "event" && (f.event === "session.tool" || (f.event === "agent" && f.payload?.stream === "tool"))) {
        const p = f.payload || {};
        const sk: string | undefined = p.sessionKey;
        const d = p.data || p; // session.tool/agent both carry the tool fields under data
        const id: string | undefined = d?.toolCallId || d?.id;
        if (sk && id) {
          setRunWaitBySession((previous: any) => {
            if (!previous[sk]) return previous;
            const next = { ...previous }; delete next[sk]; return next;
          });
          const arr = liveToolsRef.current.get(sk) ?? [];
          let entry = arr.find((x: any) => x.id === id);
          if (entry?.phase === "result" && d.phase !== "result") return;
          if (typeof p.runId === "string") observedRunBySessionRef.current.set(sk, p.runId);
          if (!chatPromptAttentionOf(pendingPromptsRef.current.get(sk) ?? [])) runStatusBySessionRef.current.set(sk, "running");
          if (d.phase !== "result") markInFlight(sk, true);
          if (!entry) {
            entry = { id, name: typeof d.name === "string" && d.name ? d.name : "tool" };
            arr.push(entry);
          } else if (typeof d.name === "string" && d.name) {
            entry.name = d.name;
          }
          entry.phase = d.phase === "result" ? "result" : d.phase === "update" ? "update" : "start";
          if (d.args !== undefined) entry.args = mergeToolArgs(entry.args, d.args);
          if (entry.diff === undefined && d.diff) entry.diff = d.diff; // file-edit diff (write/patch start)
          if (entry.diffText === undefined && typeof d.diffText === "string" && d.diffText) entry.diffText = d.diffText; // Hermes inline_diff
          if (typeof d.durationS === "number" && d.durationS > 0) entry.durationS = d.durationS; // Hermes tool runtime
          if (d.phase === "result" && d.result !== undefined) entry.output = formatToolOutput(d.result);
          else if (d.phase === "update" && d.partialResult !== undefined) entry.output = formatToolOutput(d.partialResult);
          if (d.phase === "result") entry.pluginAppCallId = validPluginAppCallId(d.pluginAppCallId);
          if (typeof d.isError === "boolean") entry.isError = d.isError;
          else if (d.phase === "result") entry.isError = entry.isError === true || toolResultFailed(d.result);
          liveToolsRef.current.set(sk, arr);
          // R339 直播时间线:同一事件并行喂 reducer(字段与钩子契约同名直传)。
          timelineFeed(sk, {
            kind: "tool",
            toolCallId: id,
            name: typeof d.name === "string" && d.name ? d.name : undefined,
            args: d.args,
            phase: d.phase === "result" ? "result" : d.phase === "update" ? "update" : "start",
            result: d.result,
            pluginAppCallId: validPluginAppCallId(d.pluginAppCallId),
            partialResult: d.partialResult,
            isError: typeof d.isError === "boolean" ? d.isError : undefined,
            durationS: typeof d.durationS === "number" ? d.durationS : undefined,
            diff: d.diff,
            diffText: typeof d.diffText === "string" && d.diffText ? d.diffText : undefined,
          });
          updateSessionMessages(sk, (prev: any) => applyToolStream(prev, arr, pendingThinkingRef.current.get(sk) || "", pendingPlanRef.current.get(sk) || [], displayPromptsFor(sk)));
        }
        return;
      }
      // R339/S3:OpenClaw `stream:"item"` 带服务端毫秒级起止时刻(Date.now 域)。
      // kind:"tool" 项与 stream:"tool" 共享 toolCallId;command/patch 是同一调用的
      // 衍生项(同 toolCallId),跳过防止双记。只吃 end 相(start 的时刻在 end 帧里
      // 以 startedAt 复带)。
      if (f.type === "event" && f.event === "agent" && f.payload?.stream === "item") {
        const p = f.payload || {};
        const d = p.data || {};
        const sk: string | undefined = p.sessionKey;
        if (sk && usesChatOperationKind(chatBackendDescriptorsRef.current, backendOfSession(sk))
          && (p.backendId === undefined || usesChatOperationKind(chatBackendDescriptorsRef.current, p.backendId))
          && openclawPreamblesRef.current.ingest(p)) {
          observedRunBySessionRef.current.set(sk, p.runId);
          markInFlight(sk, true);
          if (sk === activeKeyRef.current) {
            setMessages((previous: any) => decorateHistoryWithLiveState(sk, previous));
          }
        }
        if (sk && d.kind === "tool" && d.toolCallId && d.phase === "end") {
          timelineFeed(sk, {
            kind: "toolTiming",
            toolCallId: String(d.toolCallId),
            startedAt: typeof d.startedAt === "number" ? d.startedAt : undefined,
            endedAt: typeof d.endedAt === "number" ? d.endedAt : undefined,
            failed: d.status === "failed" ? true : undefined,
            error: typeof d.error === "string" && d.error ? d.error : undefined,
          });
        }
        return;
      }
      if (f.type === "event" && f.event === "session.message") {
        const sk: string | undefined = f.payload?.sessionKey;
        if (sk) {
          bumpSession(sk, Date.now()); // any session's new message floats its agent up
          // 真实「新」消息（user/assistant、非心跳噪音、且时间戳在 2 分钟内）→ 该 agent 行改为
          // 跟随这个会话。实测 gateway 会因 role-order 自愈重置/重放把旧消息再次以
          // session.message 广播（dashboard/acp/gateway-fallback 等系统会话几分钟内能把所有
          // agent 的记忆全部改写）——新鲜度门槛挡掉幻影旧消息，刚送达的真实消息（如 TG 投递
          // 镜像）原样通过。
          try {
            const nm = f.payload?.message;
            const rawTs = nm?.timestamp;
            const mts = typeof rawTs === "number" ? rawTs : typeof rawTs === "string" ? Date.parse(rawTs) || 0 : 0;
            if (nm && (nm.role === "user" || nm.role === "assistant")
              && isRealActivity(normalize({ ...nm, timestamp: mts }))) {
              advanceRealActivity(sk, mts);
            }
            if (
              nm &&
              (nm.role === "user" || nm.role === "assistant") &&
              mts >= Date.now() - 120_000 &&
              !isNoiseForPreview(normalize(nm))
            )
              rememberChosen(sk);
          } catch {
            /* 消息形状异常 → 保持当前选择 */
          }
          // A turn that errors/aborts BEFORE producing content (e.g. a model 401 / auth
          // failure, or an idle-timeout abort) is persisted to the transcript and emitted
          // here as session.message, but the gateway SKIPS its live `chat` final/error
          // broadcast for chat.send-initiated runs that have no chatLink
          // (server-chat `skipChatErrorFinal = isChatSendRunActive && !chatLink`). With no
          // final/error event, inFlightRef never clears, so the pending bubble blinks
          // forever and this handler's reload below is gated off — the error only surfaced
          // after a manual agent-switch reload. Treat such a terminal-error assistant
          // message as the missing final: drop the in-flight mark (+ watchdog) and unlock
          // the composer, so the reload fires and the persisted error bubble renders in place.
          if (sk === activeKeyRef.current && inFlightRef.current.has(sk)) {
            const m = f.payload?.message;
            if (m?.role === "assistant" && (m.errorMessage || m.stopReason === "error" || m.stopReason === "aborted")) {
              markInFlight(sk, false);
              liveToolsRef.current.delete(sk);
              replacePendingPrompts(sk, []);
              const wd = slashWatchdogRef.current.get(sk);
              if (wd) {
                clearTimeout(wd);
                slashWatchdogRef.current.delete(sk);
              }
              setSending(false);
            }
          }
          // {refresh:true}：这是一次**后台重载**，线程里已经有完整历史。不带这个标志时
          // loadHistory 的失败分支会 setMessages([])，一次 chat.history 超时就把整屏消息
          // 清空，让已有对话突然变成空白。
          // 一次重拉 = chat.history(1000) + 每条 user 消息一次 IndexedDB 查询；镜像投递的
          // 忙碌会话（TG 群）会按消息条数把它乘起来，全压在单条 loopback WS 上 → 300ms 合并
          // 一次。开火时条件可能已变（切走/新一轮开始），所以复判一遍。
          if (sk === activeKeyRef.current && !inFlightRef.current.has(sk)) {
            // 记下「窗口内真的收到过消息」的会话：窗口期间切走时，新会话由 openSession
            // 自己拉历史，这里不能替它再拉一遍（那是纯浪费的整段重取）。
            historyRefreshKeyRef.current = sk;
            // 窗口一旦开着就不重排——重排会让「消息比 300ms 更密」的忙碌会话永远等不到开火。
            if (!historyRefreshTimerRef.current) {
              historyRefreshTimerRef.current = setTimeout(() => {
                historyRefreshTimerRef.current = null;
                const k = historyRefreshKeyRef.current;
                historyRefreshKeyRef.current = null;
                // 开火时条件可能已变（切走/新一轮开始），复判后才拉。
                if (k && k === activeKeyRef.current && !inFlightRef.current.has(k)) {
                  void loadHistory(k, { refresh: true });
                }
              }, 300);
            }
          }
        }
      }
      };
      ws.onmessage = ev => { incoming = incoming.then(() => consumeMessage(ev)).catch(() => {
        nativeFrames.clear(); setError("聊天内容暂时无法恢复，请重新加载会话");
      }); };
    };
    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      const currentSocket = wsRef.current;
      if (currentSocket) {
        rejectPendingRpcForSocket(pending.current, currentSocket,
          Object.assign(new Error(tRef.current("chat.connectionError")), { receiptUncertain: true }));
      }
      try {
        currentSocket?.close();
      } catch {
        /* ignore */
      }
      if (wsRef.current === currentSocket) wsRef.current = null;
      gatewayContractRef.current = null;
      subagentActivity.connect(null);
      execApprovals.connect(null);
      setGatewayContract(null);
      slashWatchdogRef.current.forEach((t: any) => clearTimeout(t));
      slashWatchdogRef.current.clear();
      if (historyRefreshTimerRef.current) {
        clearTimeout(historyRefreshTimerRef.current);
        historyRefreshTimerRef.current = null;
      }
      historyRefreshKeyRef.current = null;
      if (sessionBoardRefreshTimerRef.current) {
        clearTimeout(sessionBoardRefreshTimerRef.current);
        sessionBoardRefreshTimerRef.current = null;
      }
    };
  }, [
    send,
    loadHistory,
    refreshSessions,
    bumpSession,
    advanceRealActivity,
    rememberChosen,
    chatHistoryController,
    restoreDismissedPlan,
    refreshOpenClawProgressCard,
    renderLiveStateForSession,
    execApprovals,
    replacePendingPrompts,
    verifyPendingTrackedSends,
    requestNativeStop,
    sessionSupportsDurableStop,
    clearNativeStop,
    updateSessionMessages,
  ]);

  // A new negotiated connection or a session switch restores only capabilities
  // the 8.1 hello actually advertised. Both calls use the ordinary request-id
  // map, so disconnects reject promptly and late responses cannot cross sockets.
  useEffect(() => {
    if (fixedKey || !activeKey || !gatewayContract) return;
    void execApprovals.refresh();
    if (gatewaySupportsQuestions(gatewayContract)) {
      void recoverOpenClawQuestions(activeKey);
    }
    if (gatewaySupportsProgressCards(gatewayContract)) {
      void refreshOpenClawProgressCard(activeKey);
    }
  }, [fixedKey, activeKey, gatewayContract, execApprovals, recoverOpenClawQuestions, refreshOpenClawProgressCard]);
}
