// Extracted useChatSendAndSlash domain hook from ChatPageApp.
import { retainTelemetryOperation,startTelemetryOperation,type TelemetryOperation } from "../../lib/productTelemetry";
import { useEffect,useMemo,useRef,type KeyboardEvent as ReactKeyboardEvent } from "react";
import { fmtTokens } from "../../lib/chatContextMeter";
import { type ChatToastNotice } from "../../components/ChatToast";
import { prepareChatInputForSend } from "../../api/client";
import { readChatExcerpts,markExcerptsSent,restoreExcerptDraft } from "../../lib/chatExcerpts";
import { formatChatAnnotations } from "../../lib/chatAnnotations";
import { imgCacheKey,putImages,fileCacheKey,putFiles,putOperationAttachments } from "../../lib/imageCache";
import { translateSlashDescription } from "../../lib/slashDescription";
import {
canRunSlashDuringTurn,
canRunServerSlashDuringTurn,
filterSlashCommands,
isSlashCommandInput,parseSlashInput,
recoverySlashCommandsForBackend,
shouldHandleSlashLocally,
slashArgQuery,
slashQuery,SLASH_COMMANDS,
type SlashCommand
} from "../../lib/slashCommands";
import {
buildChatSendParams,uploadedAttachmentBytes,
buildCompactParams,gatewayRequestPayloadBudget,
PAGE_QUOTE_MIME_TYPE,prependChatQuote,type ChatAttachment
} from "../../lib/chatRuntime";
import {
type PendingNativeChatStop,shouldTrackChatSend,isExplicitChatSendRejection,isUncertainChatSendReceipt,chatVerificationNoticeKey
} from "../../lib/chatSendRecovery";
import { openClawInspirationSendOperationId } from "../../lib/chatOptimisticHistory";
import {
createTimeline
} from "../../lib/turnTimeline";
import { sessionKindOf } from "../../lib/sessionKind";
import {
supportsBackendAttachments,
supportsBackendSlash
} from "../../lib/chatBackend";
import {
chatSurfacesOf,supportsOptimisticHistory,
supportsPageQuote
} from "./chatCapabilities";
import type { ChatCapabilities } from "../../types";
import {
execSlashCommand
} from "../../api/client";


import {
progressCardPlan,ChatMsg,agentOf,
inheritedModelChoice,
DUP_SEND_WINDOW_MS,pendingNativeChatStopStore,STOP_NOTICE_DELAY_MS,
readPendingTrackedSends,
rememberPendingTrackedSend,
hasPendingTrackedSend,
forgetPendingTrackedSend,QUEUE_FLUSH_DELAY_MS,
SlashSend,
QueuedMsg,FILE_CACHE_MAX_BYTES,composePendingParts,settlePendingAssistant,appendSteeringMessage,quotedChatAttachment
} from "./chatMessageModel";
import type { SessionRow } from "./chatMessageModel";


export interface UseChatSendAndSlashParams {
  activeKeyRef: any;
  canStartChatSend: any;
  sendQueueRef: any;
  telemetrySends: any;
  setQueueTick: any;
  backendOfSession: any;
  composerChoice: any;
  requireComposerModel: any;
  restoreSendDraft: any;
  inspectChatSendPayload: any;
  showPayloadLimit: any;
  recentSendRef: any;
  reqId: any;
  maxPayloadForSession: any;
  setError: any;
  t: any;
  interactiveRunsRef: any;
  markInFlight: any;
  setVerificationKeys: any;
  verifyPendingTrackedSends: any;
  send: any;
  preparingSecretInputRef: any;
  chatBackendDescriptorsRef: any;
  sendControllerRef: any;
  wsRef: any;
  inFlightRef: any;
  draftsRef: any;
  flushQueueRef: any;
  inFlightModelRef: any;
  messagesRef: any;
  liveTimelinesRef: any;
  runStatusBySessionRef: any;
  setRunWaitBySession: any;
  liveToolsRef: any;
  pendingThinkingRef: any;
  liveTextRef: any;
  steerTextBaselineRef: any;
  progressCardsRef: any;
  pendingPlanRef: any;
  observedRunBySessionRef: any;
  observedNativeRunBySessionRef: any;
  timelineFeed: any;
  setSending: any;
  advanceRealActivity: any;
  stoppedScrollKeyRef: any;
  beginReplyTurn: (key: string) => void;
  forgetReplyTurn: (key: string) => void;
  stopNoticeDeadlines: any;
  restoredRecoveryRef: any;
  optimisticHistoryRef: any;
  chatBackendDescriptors: any;
  chatHistoryController: any;
  setMessages: any;
  slashWatchdogRef: any;
  setToast: any;
  pendingSendDraftRef: any;
  error: any;
  nativeStopsRef: any;
  clearNativeStop: any;
  restoreRejectedSend: any;
  usesRuntimeModelPicker: any;
  runtimeModels: any;
  sendChatMessageRef: any;
  inspectChatSteerPayload: any;
  chatSteerParams: any;
  loadHistory: any;
  setRunningKeys: any;
  setInput: any;
  connected: any;
  connectedBackends: any;
  sessionsRef: any;
  setComposerAttachments: any;
  sendController: any;
  verificationKeys: any;
  canSteerSession: any;
  activeKey: any;
  queueTick: any;
  readyAgentIds: any;
  gatewayCompactions: any;
  updateSessionMessages: any;
  historyControllerRef: any;
  refreshSessions: any;
  sessionOpenIntentRef: any;
  models: any;
  modelsBackendRef: any;
  ensureSessionRow: any;
  activeGroupIdRef: any;
  openSession: any;
  pushLocal: any;
  getDeferredActions: () => {
    activePermissionMode: any;
    permissionOptions: any;
    changePermissionMode: any;
    renameSessionTo: any;
    active: SessionRow | null;
    slashPool: () => SlashCommand[];
  };
  messages: any;
  changeModel: any;
  patchSession: any;
  setFastByKey: any;
  fastByKey: any;
  openclawPreamblesRef: any;
  localSlashHistoryRef: any;
  helpText: any;
  reloadOnFinalRef: any;
  replacePendingPrompts: any;
  archivePrefixRef: any;
  setArchive: any;
  inputRef: any;
  quote: any;
  attachments: any;
  capabilitiesForSession: any;
  input: any;
  draftExcerpts: any;
  awaitingPickRef: any;
  attachmentsRef: any;
  excerpts: any;
  histRef: any;
  histPosRef: any;
  setSlashOpen: any;
  setQuote: any;
  immersiveRef: any;
  immersiveInputRef: any;
  composerRef: any;
  setSlashMode: any;
  setSlashItems: any;
  setSlashIndex: any;
  setSlashArgCmd: any;
  setSlashArgItems: any;
  slashArgCmd: any;
  histDraftRef: any;
  slashOpen: any;
  slashMode: any;
  slashArgItems: any;
  slashItems: any;
  slashIndex: any;
  serviceRecoveryBusyRef: any;
  recoveryBackends: any;
  sessionSupportsDurableStop: any;
  setPendingNativeStops: any;
  threadRef: any;
  requestNativeStop: any;
  refreshGroupChats: any;
  refreshActiveModelsRef: any;
}

export function useChatSendAndSlash(params: UseChatSendAndSlashParams) {
  const {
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
    getDeferredActions,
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
  } = params;

  // Send text (+ optional attachments) as a chat message via chat.send. `isSlash`
  // shows a slow-operation hint after a quiet period. Only a real terminal
  // event, cancellation or reconciliation may release the in-flight operation.
  const sendChatMessage = async (
    text: string,
    atts: ChatAttachment[],
    isSlash: SlashSend = false,
    displayText = text,
    recoveryRetry = false,
    telemetrySource: "new" | TelemetryOperation | null = "new",
    queued?: QueuedMsg,
  ) => {
    const key = activeKeyRef.current;
    // 防御性门禁：即使某个新入口绕过 submit，也不能在 Hermes profile 尚未 ready
    // 时制造 RPC、乐观气泡或缓存写入。
    if (!key || !canStartChatSend(key)) return;
    // Keep the chip editable until the prepared message takes its place in
    // chat, or a definite failure returns it to the original draft.
    const ownsInput = () => !queued || sendQueueRef.current.get(key)?.[0] === queued;
    const takeInput = () => {
      if (!queued) return;
      sendQueueRef.current.get(key)!.shift();
      telemetrySends.delete(`queue:${queued.id}`);
      setQueueTick((value: any) => value + 1);
    };
    const originalBackend = backendOfSession(key);
    const expectedModel = queued && !queued.recovery ? queued.expectedModel : composerChoice.expectedModel;
    if (!requireComposerModel(expectedModel)) {
      if (!queued) restoreSendDraft(key, text, atts, isSlash);
      return;
    }
    const modelKey = JSON.stringify(expectedModel);
    const trackedSend = shouldTrackChatSend(originalBackend);
    const inputBudget = inspectChatSendPayload(key, text, atts, expectedModel);
    if (!inputBudget.allowed) {
      showPayloadLimit("chat.sendPayloadTooLarge", inputBudget.payloadBytes, inputBudget.maxPayload);
      return;
    }

    // Double-fire dedup (recentSendRef): once inFlightRef is clear (a reconnect wiped
    // it mid-turn, or the turn already finished), the same composed message can reach
    // here twice. An identical text re-sent to this session inside DUP_SEND_WINDOW_MS
    // is that one logical send firing again — resend it with the ORIGINAL
    // idempotencyKey so the gateway collapses it into a single turn (no duplicate user
    // message, no phantom bubble, no composer churn), while a genuinely-lost original
    // still gets delivered. Attachment sends opt out (richer payload, own key).
    const nowTs = Date.now();
    const recent = atts.length ? undefined : recentSendRef.current.get(key);
    if (recent && recent.text === text && recent.modelKey === modelKey && nowTs - recent.at < DUP_SEND_WINDOW_MS) {
      const recentParams = buildChatSendParams(key, text, recent.idem, atts, expectedModel);
      const payloadBudget = gatewayRequestPayloadBudget(
        String(reqId.current),
        "chat.send",
        recentParams,
        maxPayloadForSession(key),
      );
      if (!payloadBudget.allowed) {
        showPayloadLimit("chat.sendPayloadTooLarge", payloadBudget.payloadBytes, payloadBudget.maxPayload);
        return;
      }
      recent.at = nowTs;
      if (trackedSend && !rememberPendingTrackedSend(key, recent.idem, undefined, originalBackend)) {
        if (!queued) restoreSendDraft(key, text, atts, isSlash);
        setError(t("chat.sendTrackingUnavailable"));
        return;
      }
      takeInput();
      interactiveRunsRef.current.add(key);
      if (trackedSend) {
        markInFlight(key, true);
        setVerificationKeys((previous: any) => new Set(previous).add(key));
        void verifyPendingTrackedSends(key);
      } else void send("chat.send", recentParams).catch(() => {});
      return;
    }
    const idem = crypto.randomUUID();
    const telemetry = telemetrySource === "new" ? startTelemetryOperation("chat_send", originalBackend) : telemetrySource;
    const statsKey = `${key}\0${idem}`;

    let inspirationOperationId: string | undefined;
    preparingSecretInputRef.current.add(key);
    try {
      const optimisticOriginal = supportsOptimisticHistory(chatBackendDescriptorsRef.current, originalBackend);
      const [prepared, operationId] = await Promise.all([
        prepareChatInputForSend(key, idem, text),
        optimisticOriginal ? openClawInspirationSendOperationId(key, idem).catch(() => undefined) : undefined,
      ]);
      inspirationOperationId = operationId;
      const original = text;
      text = prepared.text;
      if (displayText === original) displayText = prepared.text;
      else displayText = (await prepareChatInputForSend(key, `${idem}:display`, displayText)).text;
      if (!ownsInput()) return;
      if (activeKeyRef.current !== key || !sendControllerRef.current.canSend(key)
        || wsRef.current?.readyState !== WebSocket.OPEN || backendOfSession(key) !== originalBackend
        || inFlightRef.current.has(key) || hasPendingTrackedSend(key)) {
        if (!queued) { telemetry?.finish("canceled"); restoreSendDraft(key, text, atts, isSlash); }
        return;
      }
      if (isSlash !== "button") draftsRef.current.delete(key);
    } catch (error) {
      if (!ownsInput()) return;
      takeInput();
      telemetry?.finish("error", error);
      restoreSendDraft(key, text, atts, isSlash);
      if (activeKeyRef.current === key) {
        setError({
          sessionKey: key,
          message: error instanceof Error ? error.message : "这条消息暂时无法安全发送，请稍后重试。内容已为你保留",
        });
      }
      return;
    } finally {
      preparingSecretInputRef.current.delete(key);
      if (sendQueueRef.current.get(key)?.length && (!queued || !ownsInput())) {
        setTimeout(() => flushQueueRef.current?.(key), QUEUE_FLUSH_DELAY_MS);
      }
    }

    const params = buildChatSendParams(key, text, idem, atts, expectedModel);
    const payloadBudget = gatewayRequestPayloadBudget(
      String(reqId.current),
      "chat.send",
      params,
      maxPayloadForSession(key),
    );
    if (!payloadBudget.allowed) {
      takeInput();
      restoreSendDraft(key, text, atts, isSlash);
      telemetry?.finish("error", "VALIDATION_ERROR");
      showPayloadLimit("chat.sendPayloadTooLarge", payloadBudget.payloadBytes, payloadBudget.maxPayload);
      return;
    }
    if (trackedSend && !rememberPendingTrackedSend(key, idem, undefined, originalBackend, telemetry?.recoveryId)) {
      takeInput();
      restoreSendDraft(key, text, atts, isSlash);
      telemetry?.finish("error");
      setError(t("chat.sendTrackingUnavailable"));
      return;
    }
    takeInput();
    if (modelKey) inFlightModelRef.current.set(key, modelKey);
    if (!atts.length) recentSendRef.current.set(key, { text, idem, at: nowTs, modelKey });

    // Send straight into the active session, INCLUDING a ":main" tail. "main" is a
    // real, persistent session: the gateway canonicalizes it (resolveMainSessionKey)
    // and APPENDS the turn, so selecting "main" keeps the whole conversation in main.
    // The model rides main's own entry (kept current by changeModel → sessions.patch),
    // so no per-send session minting is needed. (R13 used to sessions.create a fresh
    // `dashboard:<uuid>` here to carry the picked model — but that spawned a new session
    // on every main-send, the opposite of what choosing "main" should do. Removed in
    // R20; the gateway already honors main's entry model on a plain chat.send.)

    // 本地气泡缩略/缓存只针对图片；PDF/文件走 files chip。
    const imgs = atts.filter((a) => !a.kind || a.kind === "image").map((a) => a.dataUrl);
    const nonImageAtts = atts.filter((a) => a.kind && a.kind !== "image" && a.mimeType !== PAGE_QUOTE_MIME_TYPE);
    const previousMessages = settlePendingAssistant(messagesRef.current, liveTimelinesRef.current.get(key)?.steps);
    interactiveRunsRef.current.add(key);
    runStatusBySessionRef.current.set(key, "starting");
    setRunWaitBySession((previous: any) => ({ ...previous, [key]: { kind: "starting", stage: "preparing", reason: null, since: nowTs } }));
    markInFlight(key, true);
    liveToolsRef.current.delete(key); // fresh turn → drop any prior turn's live tool cards
    pendingThinkingRef.current.delete(key);
    liveTextRef.current.delete(key);
    steerTextBaselineRef.current.delete(key);
    const durableProgress = progressCardsRef.current.get(key);
    if (durableProgress) pendingPlanRef.current.set(key, progressCardPlan(durableProgress));
    else pendingPlanRef.current.delete(key);
    // R339:新回合的直播时间线从零开始(上一轮若悬空未终结,这里硬切)。
    observedRunBySessionRef.current.delete(key);
    observedNativeRunBySessionRef.current.delete(key);
    liveTimelinesRef.current.delete(key);
    timelineFeed(key, { kind: "user", text: displayText }, undefined, nowTs);
    setSending(true);
    // An explicit user message is real activity before the long-running reply
    // finishes. updatedAt alone cannot override an already learned realTimes entry.
    advanceRealActivity(key, nowTs);
    stoppedScrollKeyRef.current = null;
    beginReplyTurn(key);
    restoredRecoveryRef.current = null;
    const nextMessages: ChatMsg[] = [
      ...previousMessages.map((message) => message.keepLiveLayout || message.settledPending
        ? { ...message, keepLiveLayout: false, settledPending: false } : message),
      {
        role: "user",
        parts: [{ type: "text", text: displayText }],
        images: imgs.length ? imgs : undefined,
        retryAttachments: atts.length ? atts : undefined,
        localSendId: trackedSend || supportsOptimisticHistory(chatBackendDescriptorsRef.current, originalBackend) ? idem : undefined,
        // 非图片附件在气泡里以 chip 呈现（此前完全不显示——发出去后用户看不到
        // 自己附了什么）。
        // 视频带上 dataURL：气泡里渲染可播放的预览窗（点击进 lightbox）。
        files: nonImageAtts.length
          ? nonImageAtts.map((a) => ({
              name: a.name,
              kind: a.kind || "file",
              src: a.dataUrl,
              ...(a.sizeBytes !== undefined ? { sizeBytes: a.sizeBytes } : {}),
              ...(a.durationMs !== undefined ? { durationMs: a.durationMs } : {}),
              ...(a.width !== undefined ? { width: a.width } : {}),
              ...(a.height !== undefined ? { height: a.height } : {}),
            }))
          : undefined,
        ts: nowTs,
      },
      {
        role: "assistant",
        parts: composePendingParts([], "", "", pendingPlanRef.current.get(key) || []),
        localSendId: trackedSend ? idem : undefined,
        pending: true,
      },
    ];
    if (supportsOptimisticHistory(chatBackendDescriptorsRef.current, originalBackend)) {
      optimisticHistoryRef.current.remember(key, nextMessages[nextMessages.length - 2], inspirationOperationId);
      void putOperationAttachments(key, idem, atts);
    } else if (!chatBackendDescriptors.get(originalBackend)?.surfaces.agentHarness) {
      // Legacy external history has no durable operation identity. Keep its
      // existing caption cache as a fallback for attributable records.
      if (imgs.length) void putImages(imgCacheKey(key, text), imgs);
      if (nonImageAtts.length) void putFiles(fileCacheKey(key, text), nonImageAtts.map(a => ({
        name: a.name, kind: a.kind || "file",
        ...(a.dataUrl.length <= FILE_CACHE_MAX_BYTES ? { src: a.dataUrl } : {}),
      })));
    }
    messagesRef.current = nextMessages;
    chatHistoryController.markSend(key, nextMessages);
    setMessages(nextMessages);
    // 2026.8.1: each attachment carries raw base64 at top level. Hermes already
    // accepts this public envelope, so the page stays transport-neutral.
    if (isSlash) {
      const timer = setTimeout(() => {
        slashWatchdogRef.current.delete(key);
        if (!inFlightRef.current.has(key)) return;
        if (activeKeyRef.current === key) {
          const hint = { text: t("chat.commandStillRunning"), kind: "pending" as const };
          setToast(hint);
          setTimeout(() => setToast((current: any) => current === hint ? null : current), 7000);
        }
      }, 18000);
      slashWatchdogRef.current.set(key, timer);
    }
    if (trackedSend) {
      // A retry that is still uncertain must be checked again, never looped.
      pendingSendDraftRef.current.set(`${key}\0${idem}`, { key, text, atts, isSlash, displayText, recoveryRetry });
    }
    retainTelemetryOperation(telemetrySends, statsKey, telemetry ?? undefined);
    try {
      await send("chat.send", params);
      if (typeof error !== "string" && error?.sessionKey === key) {
        setError((current: any) => current === error ? null : current);
      }
    } catch (e) {
      // A terminal lookup or rejection may already have settled this exact
      // send while the socket was still waiting for its original RPC reply.
      if (trackedSend && !readPendingTrackedSends().some(entry => entry.key === key && entry.idem === idem)) return;
      const uncertain = isUncertainChatSendReceipt(e);
      const observedSend = trackedSend || (uncertain && ["shoggoth", "openclaw", "hermes"].includes(originalBackend));
      if (observedSend && uncertain) {
        // A dispatched ordinary message can lose its ACK during an upstream
        // change too. Pin its original owner/key; never restore a replayable
        // draft or derive a replacement operation from the new upstream.
        const retained = trackedSend || rememberPendingTrackedSend(key, idem, undefined, originalBackend);
        runStatusBySessionRef.current.set(key, "needs_verification");
        markInFlight(key, true);
        setVerificationKeys((previous: any) => new Set(previous).add(key));
        if (retained) void verifyPendingTrackedSends(key);
        else setError(t("chat.sendTrackingUnavailable"));
        return;
      }
      telemetrySends.delete(statsKey);
      telemetry?.finish("error", e);
      const pendingStop = nativeStopsRef.current.get(key);
      if (pendingStop?.idempotencyKey === idem && pendingStop.backendId === originalBackend
        && isExplicitChatSendRejection(e)) clearNativeStop(pendingStop);
      if (trackedSend) forgetPendingTrackedSend(key, idem);
      const recoveryDraftRestored = restoreRejectedSend(idem, key);
      // A send can fail on the conversation's queued model pick, which the Service then drops.
      if (activeKeyRef.current === key && usesRuntimeModelPicker) void runtimeModels.refresh();
      markInFlight(key, false);
      const timer = slashWatchdogRef.current.get(key);
      if (timer) {
        clearTimeout(timer);
        slashWatchdogRef.current.delete(key);
      }
      if (activeKeyRef.current === key) {
        setSending(false);
        setMessages((prev: any) => [
          ...prev.filter((m: any) => !m.pending),
          // raw error + errPrefix — translated at render time (follows language switches)
          { role: "system", idempotencyKey: idem, recoveryDraftRestored, errorCode: e && typeof e === "object" && "code" in e && typeof e.code === "string" ? e.code : undefined,
            parts: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], errPrefix: "chat.sendFailed" },
        ]);
      }
    }
  };
  sendChatMessageRef.current = sendChatMessage; // keep the widget sendPrompt bridge current

  const sendSteeringMessage = async (key: string, text: string, onDispatch?: () => void) => {
    const payloadBudget = inspectChatSteerPayload(key, text);
    if (!payloadBudget.allowed) {
      showPayloadLimit("chat.sendPayloadTooLarge", payloadBudget.payloadBytes, payloadBudget.maxPayload);
      return;
    }
    onDispatch?.();
    try {
      const { payload } = await send("chat.steer", chatSteerParams(key, text));
      if (!inFlightRef.current.has(key)) {
        if (activeKeyRef.current === key) void loadHistory(key, { refresh: true });
        return;
      }
      const timeline = liveTimelinesRef.current.get(key);
      const nativeRunId = chatBackendDescriptors.get(backendOfSession(key))?.surfaces.agentHarness
        && payload?.accepted === true && typeof payload.runId === "string" ? payload.runId : undefined;
      if (nativeRunId && timeline?.nativeRunId && timeline.nativeRunId !== nativeRunId) return;
      if (nativeRunId) liveTimelinesRef.current.set(key, { ...(timeline ?? createTimeline()), nativeRunId });
      interactiveRunsRef.current.add(key);
      setRunningKeys(new Set(inFlightRef.current));
      steerTextBaselineRef.current.set(key, liveTextRef.current.get(key) || "");
      liveToolsRef.current.delete(key);
      pendingThinkingRef.current.delete(key);
      pendingPlanRef.current.delete(key);
      advanceRealActivity(key, Date.now());
      if (activeKeyRef.current !== key) return;
      const nextMessages = appendSteeringMessage(messagesRef.current, text, nativeRunId);
      messagesRef.current = nextMessages;
      setMessages(nextMessages);
      beginReplyTurn(key);
    } catch (error) {
      text = restoreExcerptDraft(key, text);
      if (activeKeyRef.current === key) {
        if (text) setInput((current: any) => current.trim() ? `${text}\n${current}` : text);
        setToast({
          text: t("chat.steerFailedRestored", {
            msg: error instanceof Error ? error.message : String(error),
          }),
          kind: "error",
        });
        setTimeout(() => setToast(null), 3200);
      } else {
        const current = draftsRef.current.get(key) || "";
        draftsRef.current.set(key, current.trim() ? `${text}\n${current}` : text);
      }
    }
  };

  // ── 待发队列操作（R357）────────────────────────────────────────────────
  // 队列此刻能不能往外发：WS 通着 **且** 目标会话所属后端在线。两个条件缺一不可——
  // 网关重启时 proxy 会降级保活浏览器 socket（`connected` 仍为 true），只判 WS 会让
  // 队首消息打进降级面并撞回 UPSTREAM_DOWN。connectedBackends 为 null = 首次探测还没
  // 回来，乐观放行（与 agent 列表的乐观显示同口径）。
  const queueSendable = (key: string): boolean =>
    connected && wsRef.current?.readyState === WebSocket.OPEN
    && (connectedBackends == null || connectedBackends.has(backendOfSession(key)));
  // 新消息和队首共用发送门禁。连不上或会话已不在列表时，待发消息仍可取回编辑。
  const canDispatchComposerMessage = (key: string) => key === activeKeyRef.current
    && canStartChatSend(key)
    && queueSendable(key)
    && sessionsRef.current.some((session: any) => session.key === key);
  const bumpQueue = () => setQueueTick((t: any) => t + 1);
  const enqueueMessage = (key: string, text: string, atts: ChatAttachment[]) => {
    const q = sendQueueRef.current.get(key) ?? [];
    const id = crypto.randomUUID();
    retainTelemetryOperation(telemetrySends, `queue:${id}`, startTelemetryOperation("chat_send", backendOfSession(key)));
    q.push({ id, text, atts, expectedModel: composerChoice.expectedModel });
    sendQueueRef.current.set(key, q);
    bumpQueue();
  };
  // 背景会话切回时由 effect 补发。回合终结时 recentSendRef 已清（R342），
  // 队首不会被 DUP_SEND_WINDOW_MS 折叠误伤。
  const flushQueue = (key: string) => {
    if (!canDispatchComposerMessage(key)) return;
    const q = sendQueueRef.current.get(key);
    if (!q?.length) return;
    const item = q[0]!;
    if (item.recovery && item.recovery.backendId !== backendOfSession(key)) return;
    const pendingWrite = runtimeModels.getPendingWrite();
    if (pendingWrite) {
      void pendingWrite.then(() => flushQueueRef.current?.(key));
      return;
    }
    const payloadBudget = inspectChatSendPayload(key, item.text, item.atts, item.expectedModel);
    if (!payloadBudget.allowed) {
      showPayloadLimit("chat.queuedPayloadTooLarge", payloadBudget.payloadBytes, payloadBudget.maxPayload);
      return;
    }
    const telemetry = telemetrySends.get(`queue:${item.id}`);
    void sendChatMessage(item.text, item.atts, item.recovery?.isSlash ?? false,
      item.recovery?.displayText ?? item.text, !!item.recovery, telemetry ?? null, item);
  };
  flushQueueRef.current = flushQueue;
  const cancelQueuedTelemetry = (id: string) => {
    telemetrySends.get(`queue:${id}`)?.finish("canceled");
    telemetrySends.delete(`queue:${id}`);
  };
  // 点击 chip 取回编辑：出队，文本回输入框（有草稿则换行拼接不覆盖），附件并回附件区。
  const reclaimQueued = (id: string) => {
    const key = activeKeyRef.current;
    if (!key) return;
    const q = sendQueueRef.current.get(key) ?? [];
    const idx = q.findIndex((m: any) => m.id === id);
    if (idx < 0) return;
    const [item] = q.splice(idx, 1);
    cancelQueuedTelemetry(id);
    bumpQueue();
    const reclaimed = restoreExcerptDraft(key, item.text);
    if (reclaimed) setInput((prev: any) => prev.trim() ? `${prev}\n${reclaimed}` : reclaimed);
    if (item.atts.length) setComposerAttachments((prev: any) => [...prev, ...item.atts]);
    visibleComposerEl()?.focus();
  };
  const removeQueued = (id: string) => {
    const key = activeKeyRef.current;
    if (!key) return;
    const q = sendQueueRef.current.get(key) ?? [];
    const idx = q.findIndex((m: any) => m.id === id);
    if (idx < 0) return;
    q.splice(idx, 1);
    cancelQueuedTelemetry(id);
    bumpQueue();
  };
  const canSteerQueued = (key: string, item: QueuedMsg) => !item.recovery && !item.text.trimStart().startsWith("/")
    && queueSendable(key) && sendController.canSend(key) && !verificationKeys.has(key) && canSteerSession(key, item.atts.length, item.expectedModel);
  const steerQueued = (key: string, item: QueuedMsg) => {
    if (activeKeyRef.current !== key || !sendQueueRef.current.get(key)?.includes(item) || !canSteerQueued(key, item)) return;
    void sendSteeringMessage(key, item.text, () => removeQueued(item.id));
  };
  const clearQueue = () => {
    const key = activeKeyRef.current;
    if (!key) return;
    for (const item of sendQueueRef.current.get(key) ?? []) cancelQueuedTelemetry(item.id);
    sendQueueRef.current.delete(key);
    bumpQueue();
  };
  // 当前会话的待发队列（渲染用）；queueTick 驱动重算。
  const activeQueue = useMemo(
    () => (activeKey ? sendQueueRef.current.get(activeKey) ?? [] : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queueTick, activeKey],
  );
  // 补发钩子，两件事共用一条路径（flushQueue 自校验，多触发无害）：
  // ① 背景会话回合终结时 flush 被跳过（非活跃），切回来补一次；
  // ② 断线期间滞留的队列，在连接/后端恢复的那一刻自动发出——deps 里的 connected 与
  //    connectedBackends 就是恢复信号，覆盖 WS 重连**和**网关降级翻回满血两条路径
  //    （后者 WS 全程没断过，只靠 onopen 挂钩会漏）。延迟同出队钩子。
  useEffect(() => {
    if (!activeKey) return;
    const timer = setTimeout(() => flushQueueRef.current?.(activeKey), QUEUE_FLUSH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [activeKey, connected, connectedBackends, readyAgentIds]);

  const compactGatewaySession = async (key: string, args: string, raw: string) => {
    if (gatewayCompactions.current.has(key)) return;
    gatewayCompactions.current.add(key);
    const pending = { text: t("chat.compacting"), kind: "pending" as const };
    setToast(pending);
    updateSessionMessages(key, (prev: any) => [...prev, { role: "user", parts: [{ type: "text", text: raw }], ts: Date.now() }]);
    const resultMessage = (text: string) => updateSessionMessages(key, (prev: any) =>
      [...prev, { role: "system", local: true, parts: [{ type: "text", text }], ts: Date.now() }]);
    try {
      const res = await send("sessions.compact", buildCompactParams(key, args));
      const r = res?.payload?.result || {};
      const detail = typeof r.tokensBefore === "number" && typeof r.tokensAfter === "number"
        ? t("chat.compactDetail", { before: fmtTokens(r.tokensBefore), after: fmtTokens(r.tokensAfter) })
        : r.tokenLine || r.headline ? `（${r.tokenLine || r.headline}）` : "";
      resultMessage(t("chat.compacted", { detail }));
      if (activeKeyRef.current === key) void loadHistory(key, { refresh: true });
      else historyControllerRef.current?.markNeedsRevalidate(key);
      void refreshSessions().catch(() => {});
    } catch (error) {
      resultMessage(t("chat.compactFailed", { msg: error instanceof Error ? error.message : String(error) }));
    } finally {
      gatewayCompactions.current.delete(key);
      setToast((current: any) => current === pending ? null : current);
    }
  };

  const creatingSessionKeys = useRef(new Set<string>());
  const createChatSession = async (key: string, workspacePath = "") => {
    if (creatingSessionKeys.current.has(key)) return;
    const { active } = getDeferredActions();
    const openIntent = sessionOpenIntentRef.current;
    const agentId = agentOf(key);
    const nativeSession = chatBackendDescriptors.get(backendOfSession(key))
      ?.surfaces.agentHarness === true;
    const workspace = workspacePath.trim();
    const inheritedChoice = inheritedModelChoice(
      models,
      active?.model,
      modelsBackendRef.current,
      active?.modelProvider,
    );
    const inheritedProvider = active?.modelProvider || inheritedChoice?.provider;
    const creationHints = !active?.model
      ? {}
      : {
          model: active.model,
          ...(inheritedProvider ? { modelProvider: inheritedProvider } : {}),
          ...(inheritedChoice?.acpProviderRef
            ? { acpProviderRef: inheritedChoice.acpProviderRef }
            : {}),
        };
    const pending = { text: t("chat.creatingSession"), kind: "pending" as const };
    const finish = (notice: ChatToastNotice, duration: number) => {
      setToast((current: any) => current === pending ? notice : current);
      setTimeout(() => setToast((current: any) => current === notice ? null : current), duration);
    };
    creatingSessionKeys.current.add(key);
    setToast(pending);
    try {
      const res = await send("sessions.create", {
        agentId,
        // Keep the parent's model selection. Native /new explicitly uses
        // the Agent default workspace when no path was supplied.
        parentSessionKey: key,
        // The proxy adapts this backend-neutral identity to the owning
        // transport; raw model ids may themselves contain `/`.
        ...creationHints,
        ...(nativeSession ? { workspace: workspace || null } : {}),
      });
      const newKey: string | undefined = res?.payload?.key;
      if (!newKey) {
        finish({ text: t("chat.createSessionNoKey"), kind: "error" }, 2600);
        return;
      }
      // A newly minted canonical id may not appear in the periodic
      // sessions.list snapshot immediately. Keep its row synthetic
      // until that same key appears in the authoritative list; otherwise
      // the post-final refresh can erase the active session for ~30s.
      ensureSessionRow(newKey, Date.now(), {
        backendId: backendOfSession(key),
        // Use the created child's authoritative choice: a legacy parent's
        // displayed mode can be derived from a different profile default.
        ...(nativeSession ? { permissionMode: res?.payload?.permissionMode } : {}),
        model: active?.model,
        modelProvider: inheritedProvider,
        thinkingLevel: active?.thinkingLevel,
        thinkingDefault: active?.thinkingDefault,
        thinkingOptions: active?.thinkingOptions,
        contextTokens: active?.contextTokens,
      });
      if (activeKeyRef.current === key && !activeGroupIdRef.current && sessionOpenIntentRef.current === openIntent) {
        await openSession(newKey);
        if (activeKeyRef.current === newKey && !activeGroupIdRef.current) focusComposer();
      }
      finish({ text: t("chat.sessionCreated"), kind: "success" }, 1600);
    } catch (error) {
      finish({ text: t("chat.createSessionFailed", { msg: error instanceof Error ? error.message : String(error) }), kind: "error" }, 2600);
    } finally {
      creatingSessionKeys.current.delete(key);
    }
  };

  // Run a recognized slash command. OpenClaw agents → handle client-side (RPC /
  // local render), mirroring OpenClaw's own Control UI (its gateway does NOT execute
  // commands arriving via chat.send — verified: they get stored with no reply).
  // Returns true when fully handled here; false → the caller sends it as a message
  // (Hermes, whose ACP adapter intercepts slash commands, and any OpenClaw command
  // we don't special-case).
  const dispatchSlash = async (cmd: SlashCommand, args: string, raw: string): Promise<boolean> => {
    const { activePermissionMode, permissionOptions, changePermissionMode, renameSessionTo, active } = getDeferredActions();
    const key = activeKeyRef.current;
    if (!key) return false;
    // Hermes：能力通用的命令（模型/停止/压缩/用量/状态/清屏/新会话——全走通用 RPC）在
    // 本地处理，与 OpenClaw 同一条路径；其余仍作为消息发出（S6 起接网关执行）。
    const nativeAgent = chatBackendDescriptors.get(backendOfSession(key))
      ?.surfaces.agentHarness === true;
    if (nativeAgent && cmd.execution === "cli") {
      pushLocal(t("chat.slashRequiresCli", { name: cmd.name, source: cmd.source || "CLI" }));
      return true;
    }
    if (nativeAgent && cmd.execution === "runtime") return false;
    const localName = nativeAgent ? cmd.name.replace(/^shoggoth:/, "") : cmd.name;
    if (!(nativeAgent && cmd.execution === "client")
      && !shouldHandleSlashLocally(agentOf(key), localName, nativeAgent)) return false;
    const echo = () =>
      setMessages((prev: any) => [...prev, { role: "user", parts: [{ type: "text", text: raw }], ts: Date.now() }]);

    // Native /clear (including /new aliases) starts a conversation. Shoggoth’s
    // /shoggoth:clear only clears the local display, just as its description says.
    let action = localName;
    if (nativeAgent && cmd.execution === "client" && cmd.name === "clear") {
      if (args && cmd.source?.startsWith("Claude Code")) {
        try { await send("sessions.patch", { key, label: args }); }
        catch (error) { pushLocal(String(error)); return true; }
      } else if (args) {
        pushLocal(`Usage: /${cmd.name}`);
        return true;
      }
      args = "";
      action = "new";
    }
    switch (action) {
      case "permission": {
        if (!args) {
          pushLocal(`${activePermissionMode}\n${permissionOptions.map((option: any) => `${option.id}: ${option.label}`).join("\n")}`);
        } else {
          const option = permissionOptions.find((candidate: any) => candidate.id === args);
          if (!option) pushLocal(`Usage: /permission <${permissionOptions.map((candidate: any) => candidate.id).join("|")}>`);
          else await changePermissionMode(option);
        }
        return true;
      }
      case "rename":
      case "name":
        if (nativeAgent && args === "--auto") pushLocal(t("chat.slashRequiresCli", { name: cmd.name, source: cmd.source || "CLI" }));
        else if (args) await renameSessionTo(args);
        else { setInput(`/${cmd.name} `); focusComposer(cmd.name.length + 2); }
        return true;
      case "copy": {
        if (args && !/^[1-9][0-9]*$/u.test(args)) {
          pushLocal(t("chat.slashRequiresCli", { name: cmd.name, source: cmd.source || "CLI" }));
          return true;
        }
        const index = args ? Number(args) : 1;
        const replies = messages.filter((message: any) => message.role === "assistant");
        const reply = Number.isSafeInteger(index) && index > 0 ? replies.at(-index) : undefined;
        const text = reply?.parts.filter((part: any) => part.type === "text").map((part: any) => part.text || "").join("\n");
        if (!text) pushLocal(t("chat.commandNoReply"));
        else {
          try { await navigator.clipboard.writeText(text); }
          catch (error) { pushLocal(String(error)); }
        }
        return true;
      }
      case "model":
        echo();
        if (args) void changeModel(args);
        else pushLocal(t("chat.currentModel", { model: active?.model || t("chat.notSet") }));
        return true;
      case "models":
        echo();
        pushLocal(
          models.length
            ? `**${t("chat.availableModels")}**\n` + models.map((m: any) => `- \`${m.id}\`${m.name && m.name !== m.id ? ` — ${m.name}` : ""}`).join("\n")
            : t("chat.noModels"),
        );
        return true;
      case "think":
        echo();
        if (args) void patchSession({ thinkingLevel: args }, t("chat.labelThinking"));
        else pushLocal(t("chat.currentThinking", { level: active?.thinkingLevel ?? active?.thinkingDefault ?? t("chat.defaultLevel") }));
        return true;
      case "verbose":
        echo();
        if (args) void patchSession({ verboseLevel: args }, "verbose");
        else pushLocal(t("chat.usageVerbose"));
        return true;
      // `/fast` 的 argOptions 里有 "status"（查询语义）。原来只判 `args === "on"`，
      // 于是 `/fast status` 变成 fastMode:false —— 想查状态反而把 fast 关了，还提示切换成功。
      case "fast": {
        echo();
        const mode = args.trim().toLowerCase();
        if (mode === "on" || mode === "off") {
          const next = mode === "on";
          if (await patchSession({ fastMode: next }, "fast")) {
            setFastByKey((m: any) => ({ ...m, [key]: next }));
          }
        } else if (mode === "status") {
          pushLocal(t("chat.fastStatus", { state: t((active?.fastMode ?? fastByKey[key]) ? "chat.fastOn" : "chat.fastOff") }));
        } else {
          pushLocal(t("chat.usageFast"));
        }
        return true;
      }
      case "stop":
        echo();
        if (sessionSupportsDurableStop(key)) {
          const outcome = await abortSession(key);
          if (outcome === "requested" || outcome === "already_stopping" || outcome === "idle") {
            pushLocal(t("chat.stopRequested"));
          } else if (outcome === "disconnected") {
            pushLocal(t("chat.stopFailed", { msg: t("chat.notConnected") }));
          } else if (outcome === "unavailable") {
            pushLocal(t("chat.stopFailed", { msg: t("chat.stopTargetUnavailable") }));
          } else if (outcome === "busy") {
            pushLocal(t("chat.stopFailed", { msg: t("chat.connectionError") }));
          }
        } else {
          try {
            await send("chat.abort", { sessionKey: key });
            markInFlight(key, false);
            if (activeKeyRef.current === key) setSending(false);
            pushLocal(t("chat.stopRequested"));
          } catch (e) {
            pushLocal(t("chat.stopFailed", { msg: e instanceof Error ? e.message : String(e) }));
          }
        }
        return true;
      case "clear":
        forgetReplyTurn(key);
        optimisticHistoryRef.current.forget(key);
        openclawPreamblesRef.current.forget(key);
        localSlashHistoryRef.current.forget(key);
        setMessages([{ role: "system", local: true, parts: [{ type: "text", text: t("chat.localCleared") }], ts: Date.now() }]);
        return true;
      case "compact":
        await compactGatewaySession(key, args, raw);
        return true;
      case "usage": {
        echo();
        const tot = active?.totalTokens;
        const lim = active?.contextTokens;
        pushLocal(
          tot
            ? t("chat.sessionUsage", {
                used: fmtTokens(tot),
                limit: lim ? t("chat.usageLimitSuffix", { limit: fmtTokens(lim), pct: Math.min(100, Math.round((tot / lim) * 100)) }) : "",
              })
            : t("chat.noUsage"),
        );
        return true;
      }
      case "status": {
        echo();
        const a = active;
        if (!a) {
          pushLocal(t("chat.noActiveSession"));
          return true;
        }
        const lim = a.contextTokens;
        const lines = [
          t("chat.statusSession", { key: a.key }),
          t("chat.statusModel", { model: a.model || t("chat.defaultModel"), provider: a.modelProvider ? t("chat.providerSuffix", { provider: a.modelProvider }) : "" }),
          a.thinkingLevel || a.thinkingDefault ? t("chat.statusThinking", { level: a.thinkingLevel ?? a.thinkingDefault }) : "",
          a.totalTokens ? t("chat.statusUsage", { used: fmtTokens(a.totalTokens), limit: lim ? ` / ${fmtTokens(lim)}` : "" }) : "",
          a.status ? t("chat.statusState", { state: a.status }) : "",
          a.hasActiveRun ? t("chat.statusRunning") : "",
        ].filter(Boolean);
        pushLocal(lines.join("\n"));
        return true;
      }
      case "agents":
        echo();
        try {
          const r = await fetch("/__api/agents?backend=openclaw");
          const d = await r.json();
          const list = Array.isArray(d?.agents) ? d.agents : Array.isArray(d) ? d : [];
          pushLocal(
            list.length ? "**" + t("chat.agentsHeading") + "**\n" + list.map((a: any) => `- ${a.id || a.name}`).join("\n") : t("chat.noAgents"),
          );
        } catch {
          pushLocal(t("chat.agentsFailed"));
        }
        return true;
      case "help":
      case "commands":
        echo();
        pushLocal(helpText(getDeferredActions().slashPool()));
        return true;
      // ---- per-session settings (all valid sessions.patch fields, like verbose/fast) ----
      case "trace":
        echo();
        if (args) void patchSession({ traceLevel: args }, "trace");
        else pushLocal(t("chat.usageTrace"));
        return true;
      case "reasoning":
        echo();
        if (args) void patchSession({ reasoningLevel: args }, t("chat.labelReasoning"));
        else pushLocal(t("chat.usageReasoning"));
        return true;
      case "elevated":
        echo();
        if (args) void patchSession({ elevatedLevel: args }, t("chat.labelElevated"));
        else pushLocal(t("chat.usageElevated"));
        return true;
      case "exec": {
        echo();
        if (!args) {
          pushLocal(t("chat.usageExec"));
          return true;
        }
        const [host, security, ask, node] = args.split(/\s+/);
        const patch: Record<string, unknown> = {};
        if (host) patch.execHost = host;
        if (security) patch.execSecurity = security;
        if (ask) patch.execAsk = ask;
        if (node) patch.execNode = node;
        void patchSession(patch, "exec");
        return true;
      }
      // ---- subagent / run control ----
      case "subagents": {
        echo();
        const aId = agentOf(key);
        const subs = sessionsRef.current
          .filter((s: any) => agentOf(s.key) === aId && sessionKindOf(s.key, s.kind) === "subagent")
          .sort((a: any, b: any) => Number(!!b.hasActiveRun) - Number(!!a.hasActiveRun) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
        if (!subs.length) {
          pushLocal(t("chat.noSubagents"));
          return true;
        }
        const activeCount = subs.filter((s: any) => s.hasActiveRun).length;
        const shown = subs.slice(0, 20);
        const more = subs.length - shown.length;
        pushLocal(
          t("chat.subagentsHeader", { total: subs.length, running: activeCount, truncated: more > 0 ? t("chat.subagentsTruncated") : "" }) + "\n" +
            shown.map((s: any) => `- \`${s.key.split(":").slice(2).join(":")}\`${s.hasActiveRun ? t("chat.runningSuffix") : ""}`).join("\n") +
            (more > 0 ? "\n" + t("chat.subagentsMore", { count: more }) : "") +
            "\n\n" + t("chat.subagentsKillHint"),
        );
        return true;
      }
      case "kill": {
        echo();
        const aId = agentOf(key);
        const subs = sessionsRef.current.filter((s: any) => agentOf(s.key) === aId && sessionKindOf(s.key, s.kind) === "subagent");
        const target = args.trim().toLowerCase();
        // "all" / no-arg → only the RUNNING subagents; otherwise match by id substring.
        const victims = !target || target === "all" ? subs.filter((s: any) => s.hasActiveRun) : subs.filter((s: any) => s.key.toLowerCase().includes(target));
        if (!victims.length) {
          pushLocal(target && target !== "all" ? t("chat.subagentNotFound", { target }) : t("chat.noRunningSubagents"));
          return true;
        }
        try {
          await Promise.all(victims.map((s: any) => send("chat.abort", { sessionKey: s.key }).catch(() => {})));
          pushLocal(t("chat.killRequested", { count: victims.length }));
        } catch (e) {
          pushLocal(t("chat.killFailed", { msg: e instanceof Error ? e.message : String(e) }));
        }
        return true;
      }
      case "steer":
        if (!args) {
          echo();
          pushLocal(t("chat.usageSteer"));
          return true;
        }
        if (nativeAgent) {
          if (!canSteerSession(key, 0)) {
            echo();
            pushLocal(t("chat.steerUnavailable"));
            return true;
          }
          await sendSteeringMessage(key, args);
          return true;
        }
        echo();
        try {
          await send("chat.send", { sessionKey: key, message: args, deliver: false, idempotencyKey: crypto.randomUUID() });
        } catch (e) {
          pushLocal(t("chat.steerFailed", { msg: e instanceof Error ? e.message : String(e) }));
        }
        return true;
      case "redirect":
        echo();
        if (!args) {
          pushLocal(t("chat.usageRedirect"));
          return true;
        }
        try {
          await send("sessions.steer", { key, message: args });
          pushLocal(t("chat.redirected"));
        } catch (e) {
          pushLocal(t("chat.redirectFailed", { msg: e instanceof Error ? e.message : String(e) }));
        }
        return true;
      case "new":
        await createChatSession(key, args);
        return true;
      case "reset": {
        // The operator session RPC enforces gateway scopes and session ownership.
        // Sending this as channel text instead also applies commands.allowFrom,
        // whose Telegram identities cannot identify the authenticated desktop user.
        // Keep argument-bearing commands (including /reset soft) with the runtime.
        if (args.trim()) {
          reloadOnFinalRef.current.add(key);
          await sendChatMessage(raw, [], true);
          return true;
        }
        const resetToast = { text: t("chat.resettingSession"), kind: "pending" as const };
        setToast(resetToast);
        try {
          await send("sessions.reset", { key, reason: "reset" });
          forgetReplyTurn(key);
          optimisticHistoryRef.current.forget(key);
          openclawPreamblesRef.current.forget(key);
          localSlashHistoryRef.current.forget(key);
          // A reset must not flush queued prompts into the fresh conversation.
          inFlightRef.current.delete(key);
          interactiveRunsRef.current.delete(key);
          runStatusBySessionRef.current.delete(key);
          recentSendRef.current.delete(key);
          setRunningKeys(new Set(inFlightRef.current));
          liveToolsRef.current.delete(key);
          pendingThinkingRef.current.delete(key);
          pendingPlanRef.current.delete(key);
          replacePendingPrompts(key, []);
          historyControllerRef.current?.markNeedsRevalidate(key);
          if (activeKeyRef.current === key) {
            setSending(false);
            archivePrefixRef.current = { key: "", msgs: [] };
            setArchive({ key, status: "idle" });
            await loadHistory(key, { refresh: true });
          }
          void refreshSessions().catch(() => {});
          if (activeKeyRef.current === key) setToast({ text: t("chat.sessionReset"), kind: "success" });
          else setToast((current: any) => current === resetToast ? null : current);
        } catch (error) {
          if (activeKeyRef.current === key) {
            setToast({ text: t("chat.resetSessionFailed", { msg: error instanceof Error ? error.message : String(error) }), kind: "error" });
          } else setToast((current: any) => current === resetToast ? null : current);
        }
        setTimeout(() => setToast(null), 2600);
        return true;
      }
      default:
        // OpenClaw's webchat only implements a subset of commands client-side — its own
        // Control UI returns "Unknown command" for the rest, the gateway has no generic
        // command-execution RPC, and chat.send doesn't run them. So instead of silently
        // sending a no-op message, give immediate feedback. (Hermes already returned
        // false above → still sent as a message for its ACP adapter to intercept.)
        // Defensive: the palette is curated to executable commands, so this shouldn't
        // be reached for OpenClaw. If it is, give feedback rather than a silent no-op.
        echo();
        pushLocal(t("chat.commandNotSupported", { name: cmd.name }));
        return true;
    }
  };

  // Reserve the command/result pair at submission, before any asynchronous RPC.
  // Completions update that pair even when a later chat turn refreshed history.
  const execServerSlash = async (key: string, raw: string) => {
    const id = crypto.randomUUID();
    const submittedAt = Date.now();
    const history = localSlashHistoryRef.current;
    const resultMessage = (text: string): ChatMsg => ({
      role: "system", local: true, localSlashId: id,
      parts: [{ type: "text", text }], ts: Date.now(),
    });
    const publish = () => {
      if (activeKeyRef.current !== key) return;
      messagesRef.current = history.merge(key, messagesRef.current);
      setMessages((previous: any) => {
        if (activeKeyRef.current !== key) return previous;
        const next = history.merge(key, previous);
        messagesRef.current = next;
        return next;
      });
    };
    const finish = (text: string) => { history.finish(key, id, resultMessage(text)); publish(); };
    history.begin(key, id, [
      { role: "user", localSlashId: id, parts: [{ type: "text", text: raw }], ts: submittedAt },
      resultMessage(t("chat.slashRunning")),
    ], messagesRef.current);
    messagesRef.current = history.merge(key, messagesRef.current);
    setMessages(messagesRef.current);
    const runningToast = { text: t("chat.slashRunning"), kind: "pending" as const };
    setToast(runningToast);
    const clearToast = () => setToast((current: any) => current === runningToast ? null : current);
    try {
      const r = await execSlashCommand(agentOf(key), key, raw);
      clearToast();
      if (!history.has(key, id)) return; // clear/reset/delete retired this operation
      if ((r.kind === "send" && r.text) || r.kind === "prefill") {
        if (activeKeyRef.current !== key || inputRef.current.trim()
          || (r.kind === "send" && (inFlightRef.current.has(key) || !sendController.canSend(key)))) {
          finish(t("chat.slashUnsent", { msg: r.text || raw }));
          if (activeKeyRef.current !== key && !draftsRef.current.has(key)) draftsRef.current.set(key, raw);
          return;
        }
        // Typed actions hand their provisional echo over to chat/the composer.
        history.forget(key, id);
        publish();
        if (r.kind === "send") await sendChatMessage(r.text!, [], true, raw);
        else {
          setInput(r.text || "");
          inputRef.current = r.text || "";
          focusComposer((r.text || "").length);
        }
        return;
      }
      if (r.executionUncertain) {
        finish(t("chat.slashUncertain", { msg: r.text || "" }));
        return;
      }
      const out = (r.text || "").trim();
      const body = out ? "```\n" + out + "\n```" : t("chat.commandNoReply");
      finish(r.warning ? `${body}\n\n> ${r.warning}` : body);
    } catch (e) {
      clearToast();
      if (!history.has(key, id)) return;
      finish(t("chat.slashFailed", { msg: e instanceof Error ? e.message : String(e) }));
    }
  };

  const quotedAttachmentsForSession = (key: string, caps: ChatCapabilities | undefined) => {
    if (quote?.key !== key) return [];
    const backendId = backendOfSession(key);
    const supportsAttachments = supportsBackendAttachments(backendId, caps, chatSurfacesOf(chatBackendDescriptors, backendId));
    return (quote.media?.flatMap(quotedChatAttachment) ?? []).filter((item: any) => {
      if (item.pageQuote) return supportsPageQuote(chatBackendDescriptors, backendId, caps);
      if (!supportsAttachments) return false;
      const kind = !item.kind || item.kind === "image" ? "image" : item.kind === "pdf" ? "pdf" : "file";
      if (!caps) return kind === "image";
      const supported = caps.attachments[kind];
      return !!supported && (!supported.maxBytes || (item.sizeBytes ?? 0) <= supported.maxBytes);
    });
  };
  const submit = async (overrideText?: string) => {
    const key = activeKeyRef.current;
    // 第一条可执行逻辑就是 readiness 门禁：拒绝时草稿、引用、附件、历史和队列均不动。
    if (!sendController.composerButton(key, () => true)) return;
    if (attachments.length && key
      && !supportsBackendAttachments(backendOfSession(key), capabilitiesForSession(key), chatSurfacesOf(chatBackendDescriptors, backendOfSession(key)))) {
      const name = attachments[0]?.name ?? "";
      setComposerAttachments([]);
      setToast({ text: t("chat.attachKindUnsupported", { name }), kind: "error" });
      setTimeout(() => setToast(null), 2600);
      return;
    }
    const text = (overrideText ?? input).trim();
    if ((!text && !attachments.length && !draftExcerpts.length) || !key) return;
    // Confirmation of background settings precedes taking ownership of the draft.
    const pendingWrite = runtimeModels.getPendingWrite();
    if (pendingWrite) {
      if (awaitingPickRef.current.has(key)) return;
      awaitingPickRef.current.add(key);
      const draft = inputRef.current;
      const draftAttachments = attachmentsRef.current;
      const saved = await pendingWrite.finally(() => awaitingPickRef.current.delete(key));
      if (activeKeyRef.current !== key || inputRef.current !== draft || attachmentsRef.current !== draftAttachments
        || readChatExcerpts(key) !== excerpts) return;
      // A later pick can replace the one shown when Enter was pressed. Preserve
      // the draft instead of submitting it on either route without confirmation.
      const changed = saved.selection && (saved.selection.bindingId !== composerChoice.bindingId
        || saved.selection.model !== composerChoice.model || saved.selection.modelProviderRef !== composerChoice.modelProviderRef);
      if (saved.model === false || changed) {
        const notice = { text: t(saved.model === false ? "chat.modelSwitchFailedNotSent" : "chat.modelChangedNotSent"), kind: "error" as const };
        setToast(notice);
        setTimeout(() => setToast((current: any) => current === notice ? null : current), 3200);
        return;
      }
      if (saved.thinking === false || saved.fast === false) return;
    }
    // 轮次控制命令与故障恢复用的 /new 必须能穿过 in-flight 守卫；
    // 其余 slash 仍在当前轮次结束前拦截。
    const visibleSlashPool = getDeferredActions().slashPool();
    const backendId = backendOfSession(key);
    const isContinuation = chatBackendDescriptors.get(backendId)?.surfaces.structuredChatContinuation === true
      && /^\/continue-task(?:\s|$)/u.test(text);
    const hasServerSlashSurface = supportsBackendSlash(
      backendId,
      capabilitiesForSession(key),
      chatSurfacesOf(chatBackendDescriptors, backendId),
    ) || chatBackendDescriptors.get(backendId)?.surfaces.agentHarness === true;
    const recoverySlashPool = recoverySlashCommandsForBackend(
      hasServerSlashSurface,
      SLASH_COMMANDS,
    ).filter((command) => !visibleSlashPool.some((visible: any) => visible.name === command.name));
    const parsedSlash = !isContinuation && !attachments.length && text.startsWith("/")
      ? parseSlashInput(text, [...visibleSlashPool, ...recoverySlashPool])
      : null;
    const concurrentServerSlash = !!parsedSlash && canRunServerSlashDuringTurn(parsedSlash.command);
    const isRunControl = !!parsedSlash && (canRunSlashDuringTurn(parsedSlash.command.name)
      || concurrentServerSlash
      || (parsedSlash.command.name === "clear" && parsedSlash.command.execution === "client"
        && parsedSlash.command.source !== "Shoggoth"));
    const inFlight = inFlightRef.current.has(key);
    // 生成中仅拦截 slash 形态的非回合控制命令。普通消息仍可插话或排队。
    const looksSlash = !isContinuation && !attachments.length && (parsedSlash !== null || isSlashCommandInput(text));
    if (inFlight && looksSlash && !isRunControl) return;

    // record the sent input for ↑/↓ recall (per session, dedup consecutive, cap 50)
    if (text) {
      const h = histRef.current.get(key) ?? [];
      if (h[h.length - 1] !== text) {
        h.push(text);
        if (h.length > 50) h.shift();
        histRef.current.set(key, h);
      }
      histPosRef.current = -1;
    }

    // Slash-command interception (only a bare command, no attachments). Recognized
    // commands on OpenClaw run client-side; otherwise the command rides chat.send
    // (Hermes ACP intercepts it; an unrecognized "/x" goes as plain text).
    if (parsedSlash) {
      if (!sendController.slash(key, () => true)) return;
      setInput("");
      setSlashOpen(false);
      setQuote(null); // slash commands don't carry a quote
      const handled = await dispatchSlash(parsedSlash.command, parsedSlash.args, text);
      if (handled) return;
      // 未被客户端处理。生成中不把它当普通消息排队发出去——那既不会停下当前
      // 轮次，也会在 transcript 里留下一条莫名其妙的用户消息。
      if (inFlight && !concurrentServerSlash) {
        pushLocal(t("chat.busySlash"));
        return;
      }
      // 声明 slash 能力的后端（Hermes 网关）→ 服务端执行面（官方 slash worker
      // 同款），typed 结果分派；否则命令随 chat.send 出（OpenClaw 兜底语义）。
      if (hasServerSlashSurface) {
        await execServerSlash(key, text);
        return;
      }
      await sendChatMessage(text, [], true); // recognized but not client-handled → message + watchdog
      return;
    }
    // 未识别的 / 输入：有服务端执行面就交给它（覆盖官方全量命令与 skills 命令），
    // 否则按普通消息发出。
    if (!isContinuation && isSlashCommandInput(text) && !attachments.length && hasServerSlashSurface) {
      setInput("");
      setSlashOpen(false);
      setQuote(null);
      if (inFlight) {
        pushLocal(t("chat.busySlash"));
        return;
      }
      await execServerSlash(key, text);
      return;
    }
    // unrecognized slash → fall through and send as a normal message

    // Prepend the quoted message as a markdown blockquote (every line gets `>` so
    // a multi-line quote — e.g. a whole cron report — stays one quote block).
    // Session-pinned: a quote captured in another session never rides this send.
    // Skipped when the draft already opens with this exact quote block — pasting
    // a sent quote-carrying message back in while the quote bar is armed would
    // otherwise stack a second `> ` prefix (R115).
    const q = !isContinuation && quote && quote.key === key ? quote : null;
    const selected = !isContinuation && overrideText === undefined ? draftExcerpts : [];
    const outgoing = formatChatAnnotations(q ? prependChatQuote(text, q.text) : text, selected,
      t("excerpt.count", { count: selected.length }));
    const caps = capabilitiesForSession(key);
    const quoted = q ? quotedAttachmentsForSession(key, caps) : [];
    const atts = [...attachments, ...quoted];
    if (quoted.length && ((caps?.maxAttachments && atts.length > caps.maxAttachments)
      || (caps?.maxAttachmentBytes && uploadedAttachmentBytes(atts) > caps.maxAttachmentBytes))) {
      const notice = { text: t("chat.attachBatchLimit", { count: caps.maxAttachments,
        limit: Math.round((caps.maxAttachmentBytes || 0) / 1024 / 1024) }), kind: "error" as const };
      setToast(notice);
      setTimeout(() => setToast((current: any) => current === notice ? null : current), 2600);
      return;
    }
    if (!requireComposerModel(composerChoice.expectedModel)) return;
    const shouldSteer = !isContinuation && canSteerSession(key, atts.length);
    const payloadBudget = shouldSteer
      ? inspectChatSteerPayload(key, outgoing)
      : inspectChatSendPayload(key, outgoing, atts);
    if (!payloadBudget.allowed) {
      showPayloadLimit("chat.sendPayloadTooLarge", payloadBudget.payloadBytes, payloadBudget.maxPayload);
      return;
    }
    // Retain the draft while the Stop button (and, if overdue, its notice) shows progress.
    if (nativeStopsRef.current.has(key)) return;
    if (hasPendingTrackedSend(key) && (verificationKeys.has(key)
      || runStatusBySessionRef.current.get(key) === "needs_verification")) {
      setToast({ text: t(chatVerificationNoticeKey(readPendingTrackedSends().find(entry => entry.key === key))), kind: "error" });
      return;
    }
    setInput("");
    setComposerAttachments([]);
    setQuote(null);
    markExcerptsSent(key, selected);
    if (shouldSteer) {
      await sendSteeringMessage(key, outgoing);
      return;
    }
    if (!sendQueueRef.current.get(key)?.length && canDispatchComposerMessage(key)) {
      await sendChatMessage(outgoing, atts);
      return;
    }
    // 暂时无法开启新回合，或者已有待发消息时，按队列顺序发送。
    enqueueMessage(key, outgoing, atts);
    flushQueue(key);
  };

  // 当前「可见」的 composer 输入框：沉浸模式开着时是沉浸层的 textarea，否则是普通 composer。
  const visibleComposerEl = () =>
    (immersiveRef.current ? immersiveInputRef.current : null) ?? composerRef.current;

  const focusComposer = (caret?: number) =>
    requestAnimationFrame(() => {
      const el = visibleComposerEl();
      if (!el) return;
      el.focus();
      const pos = caret ?? el.value.length;
      el.setSelectionRange(pos, pos);
    });

  // Type-anywhere: a printable keystroke while focus sits outside any editable
  // control focuses the composer so the character lands in it. Focus must happen
  // synchronously inside keydown — focusComposer's rAF would run after the
  // character is inserted and silently drop the first keystroke.
  useEffect(() => {
    const onTypeAnywhere = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return; // keep shortcuts as shortcuts
      if (e.isComposing) return;
      if (e.key.length !== 1) return; // printable characters only (skips Enter/Escape/F-keys/arrows…)
      const t = e.target;
      if (t instanceof HTMLElement) {
        if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
        if (t.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return; // don't steal focus from open popups
        if (t.closest(".chat-header, .chat-plan-dock, .chat-archive-bar.is-retry")) return; // retain native keyboard activation
      }
      const el = visibleComposerEl();
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length); // append after the current draft
    };
    document.addEventListener("keydown", onTypeAnywhere);
    return () => document.removeEventListener("keydown", onTypeAnywhere);
  }, []);

  // Recompute the palette from the composer text. "/partial" → command list; a
  // recognized "/cmd " (or "/cmd part") whose command has fixed options → the
  // arg-picker submenu; anything else → closed.
  const updateSlashMenu = (value: string) => {
    const q = slashQuery(value);
    if (q !== null) {
      const items = filterSlashCommands(q, getDeferredActions().slashPool(), (cmd) => translateSlashDescription(cmd.description, t));
      setSlashMode("command");
      setSlashItems(items);
      setSlashOpen(true);
      setSlashIndex(0);
      return;
    }
    const aq = slashArgQuery(value);
    if (aq) {
      const cmd = getDeferredActions().slashPool().find((c: any) => c.name === aq.name || c.aliases?.some((a: any) => a.toLowerCase() === aq.name));
      if (cmd?.argOptions?.length) {
        const partial = aq.argPartial.toLowerCase();
        const opts = partial ? cmd.argOptions.filter((o: any) => o.toLowerCase().startsWith(partial)) : cmd.argOptions;
        if (opts.length) {
          setSlashMode("args");
          setSlashArgCmd(cmd);
          setSlashArgItems(opts);
          setSlashOpen(true);
          setSlashIndex(0);
          return;
        }
      }
    }
    setSlashOpen(false);
  };

  // Pick a command: fill "/cmd " (then open its arg-picker if it has fixed options)
  // or "/cmd" for no-arg commands. Never auto-sends.
  const applySlashCommand = (cmd: SlashCommand) => {
    const next = cmd.args ? `/${cmd.name} ` : `/${cmd.name}`;
    setInput(next);
    inputRef.current = next;
    if (cmd.args) updateSlashMenu(next);
    else setSlashOpen(false);
    focusComposer(next.length);
  };

  // Pick an option from the arg-picker submenu. Tab fills "/cmd opt"; Enter fills + runs.
  const applySlashArg = (opt: string, run: boolean) => {
    const name = slashArgCmd?.name ?? "";
    const next = `/${name} ${opt}`;
    setInput(next);
    inputRef.current = next;
    setSlashOpen(false);
    setSlashMode("command");
    if (run) void submit(next);
    else focusComposer(next.length);
  };

  // ↑/↓ recall of previously-sent messages (per session). dir -1 = older, 1 = newer.
  const recallHistory = (dir: -1 | 1): boolean => {
    const key = activeKeyRef.current;
    if (!key) return false;
    const hist = histRef.current.get(key) ?? [];
    if (!hist.length) return false;
    if (dir === -1) {
      if (histPosRef.current === -1) {
        histDraftRef.current = inputRef.current;
        histPosRef.current = hist.length - 1;
      } else if (histPosRef.current > 0) {
        histPosRef.current -= 1;
      }
    } else {
      if (histPosRef.current === -1) return false;
      if (histPosRef.current < hist.length - 1) {
        histPosRef.current += 1;
      } else {
        histPosRef.current = -1;
        const d = histDraftRef.current;
        setInput(d);
        inputRef.current = d;
        focusComposer(d.length);
        return true;
      }
    }
    const v = hist[histPosRef.current];
    setInput(v);
    inputRef.current = v;
    focusComposer(v.length);
    return true;
  };

  // 普通 composer 与沉浸 composer 共享的输入处理：值变更（slash 菜单联动 + 历史召回退出）
  // 与键盘（IME 组合守卫 / slash 导航 / ↑↓ 召回 / Enter 发送）。沉浸层独立 textarea 若不走
  // 这套，会丢 IME 守卫（中文选词 Enter 直接把拼音发出去）和 slash/召回能力。
  const composerChange = (v: string) => {
    setInput(v);
    inputRef.current = v;
    histPosRef.current = -1; // typing exits history recall
    updateSlashMenu(v);
  };
  const composerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.nativeEvent as { isComposing?: boolean }).isComposing) return; // mid-IME (中文输入法) → don't send/navigate
    if (slashOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashOpen(false);
        return;
      }
      const len = slashMode === "args" ? slashArgItems.length : slashItems.length;
      if (len > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSlashIndex((i: any) => (i + 1) % len);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setSlashIndex((i: any) => (i - 1 + len) % len);
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          if (slashMode === "args") applySlashArg(slashArgItems[slashIndex], e.key === "Enter");
          else applySlashCommand(slashItems[slashIndex]);
          return;
        }
      }
    } else {
      // history recall (↑ at caret start / ↓ while recalling)——用事件自身的 textarea，
      // 普通/沉浸两个输入框都各自成立
      const el = e.currentTarget;
      if (e.key === "ArrowUp" && el.selectionStart === 0 && el.selectionEnd === 0) {
        if (recallHistory(-1)) {
          e.preventDefault();
          return;
        }
      }
      if (e.key === "ArrowDown" && histPosRef.current !== -1) {
        if (recallHistory(1)) {
          e.preventDefault();
          return;
        }
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const key = activeKeyRef.current;
      if (immersiveRef.current) sendController.immersiveEnter(key, () => { void submit(); });
      else sendController.composerEnter(key, () => { void submit(); });
    }
  };

  // Stop a session's active run (composer Stop button and /stop → durable native stop or chat.abort).
  const abortSession = async (key: string): Promise<"requested" | "already_stopping" | "unavailable" | "disconnected" | "idle" | "busy" | "failed"> => {
    if (!key || serviceRecoveryBusyRef.current || recoveryBackends.has(backendOfSession(key))) return "busy";
    if (sessionSupportsDurableStop(key)) {
      if (nativeStopsRef.current.has(key)) return "already_stopping";
      const backendId = backendOfSession(key);
      const tracked = readPendingTrackedSends().find(entry => entry.key === key && (!entry.backendId || entry.backendId === backendId));
      const runId = observedNativeRunBySessionRef.current.get(key);
      const target: PendingNativeChatStop | null = tracked ? { key, backendId, idempotencyKey: tracked.idem }
        : runId ? { key, backendId, runId } : null;
      if (!target) {
        if (!inFlightRef.current.has(key)) return "idle";
        void loadHistory(key, { refresh: true });
        setError({ sessionKey: key, stopFailed: true, message: t("chat.stopTargetUnavailable") });
        return "unavailable";
      }
      if (wsRef.current?.readyState !== WebSocket.OPEN) return "disconnected";
      setError((previous: any) => typeof previous !== "string" && previous?.stopFailed && previous.sessionKey === key ? null : previous);
      stopNoticeDeadlines.current.set(target, performance.now() + STOP_NOTICE_DELAY_MS);
      const next = new Map(nativeStopsRef.current).set(key, target);
      nativeStopsRef.current = next;
      setPendingNativeStops(next);
      pendingNativeChatStopStore.remember(target);
      stoppedScrollKeyRef.current = key;
      const thread = threadRef.current;
      thread?.scrollTo({ top: thread.scrollTop, behavior: "instant" });
      return (await requestNativeStop(target, false)) || "requested";
    }
    const previousScrollKey = stoppedScrollKeyRef.current;
    stoppedScrollKeyRef.current = key;
    // Stop keeps the reading position even if a terminal notice grows the tail.
    const thread = threadRef.current;
    thread?.scrollTo({ top: thread.scrollTop, behavior: "instant" });
    try {
      await send("chat.abort", { sessionKey: key });
    } catch (error) {
      if (stoppedScrollKeyRef.current === key) stoppedScrollKeyRef.current = previousScrollKey;
      setError(error instanceof Error ? error.message : String(error));
      return "failed";
    }
    markInFlight(key, false);
    if (activeKeyRef.current === key) {
      setSending(false);
      const timeline = liveTimelinesRef.current.get(key);
      setMessages((prev: any) => settlePendingAssistant(prev, timeline?.nativeRunId ? timeline.steps : undefined, timeline?.nativeRunId));
    }
    return "requested";
  };

  // Stop the active session's run (composer Stop button → chat.abort).
  const abortActive = async () => {
    const key = activeKeyRef.current;
    if (!key) return;
    await abortSession(key);
  };

  // Manual refresh: re-pull sessions, groups, active history, and the current model menu.
  // 等历史也落地再 resolve —— 导航栏刷新（lib/page-refresh）靠这个 promise 决定
  // 什么时候弹「已刷新」，提前 resolve 会让 toast 跑在内容前面。
  const refreshChatOrThrow = async () => {
    await Promise.all([refreshSessions(), refreshGroupChats()]);
    if (activeKeyRef.current) await loadHistory(activeKeyRef.current);
    await refreshActiveModelsRef.current?.();
  };
  // 沉浸模式的刷新键沿用「失败就静默」的老语义；导航栏刷新走会抛的那个——它要拿
  // 失败去弹红 toast，吞掉的话 WS 断了也照报「已刷新」（R371）。
  const refreshChat = async () => {
    try {
      await refreshChatOrThrow();
    } catch {
      /* ignore */
    }
  };

  return {
    composerChange,
    sendChatMessage,
    sendSteeringMessage,
    createChatSession,
    dispatchSlash,
    execServerSlash,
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
  };
}
