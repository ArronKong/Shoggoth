// Extracted send operation recovery and durable native stop reconciliation hook.
import { restoreChatTelemetryOperation,retainTelemetryOperation,runtimeTelemetryType } from "../../lib/productTelemetry";
import { useCallback } from "react";
import {
nativeChatStopIsTerminal,
type PendingNativeChatStop,classifyChatSendObservation
} from "../../lib/chatSendRecovery";
import {
supportsAuthoritativeOperationRecovery,usesChatOperationKind
} from "./chatCapabilities";


import {
progressCardPlan,agentOf,pendingChatSendStore,readPendingTrackedSends,hasPendingTrackedSend,
forgetPendingTrackedSend,settlePendingAssistant
} from "./chatMessageModel";


export interface UseChatSendRecoveryParams {
  loadHistory: any;
  setVerificationKeys: any;
  backendOfSession: any;
  chatBackendDescriptorsRef: any;
  pendingReceiptReadsRef: any;
  sendObservationEpochRef: any;
  send: any;
  terminalObservedSendRef: any;
  acceptTrackedSend: any;
  runStatusBySessionRef: any;
  telemetrySends: any;
  nativeStopsRef: any;
  clearNativeStop: any;
  pendingSendDraftRef: any;
  optimisticHistoryRef: any;
  sendQueueRef: any;
  setQueueTick: any;
  restoreRejectedSend: any;
  activeKeyRef: any;
  tRef: any;
  setToast: any;
  setError: any;
  liveTimelinesRef: any;
  timelineFeed: any;
  updateSessionMessages: any;
  liveToolsRef: any;
  pendingThinkingRef: any;
  progressCardsRef: any;
  pendingPlanRef: any;
  replacePendingPrompts: any;
  liveTextRef: any;
  steerTextBaselineRef: any;
  markInFlight: any;
  setSending: any;
  inFlightRef: any;
  verifyTrackedSendRef: any;
  stopRequestsRef: any;
  sessionSupportsDurableStop: any;
  observedNativeRunBySessionRef: any;
}

export function useChatSendRecovery(params: UseChatSendRecoveryParams) {
  const {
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
    setError,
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
  } = params;

  const verifyPendingTrackedSends = useCallback(async (onlyKey?: string,
    { userRequestedCheck = false, pollOperationId }: { userRequestedCheck?: boolean; pollOperationId?: string } = {}): Promise<void> => {
    const entries = readPendingTrackedSends().filter(entry => (!onlyKey || entry.key === onlyKey)
      && (!pollOperationId || entry.idem === pollOperationId));
    if (onlyKey && entries.length === 0 && !pollOperationId) {
      await loadHistory(onlyKey, { refresh: true });
      if (hasPendingTrackedSend(onlyKey)) return;
      setVerificationKeys((previous: any) => {
        if (!previous.has(onlyKey)) return previous;
        const next = new Set(previous); next.delete(onlyKey); return next;
      });
      return;
    }
    await Promise.all(entries.map(async (entry) => {
      const entryBackend = backendOfSession(entry.key);
      const entryAuthoritative = supportsAuthoritativeOperationRecovery(chatBackendDescriptorsRef.current, entryBackend);
      const ownerAuthoritative = !entry.backendId
        || supportsAuthoritativeOperationRecovery(chatBackendDescriptorsRef.current, entry.backendId);
      // A timer only reads the original authoritative operation. Give an event or a
      // manual check already in progress precedence, including reconciliation.
      if (pollOperationId && (pendingReceiptReadsRef.current.has(entry.key)
        || !entryAuthoritative || !ownerAuthoritative)) return;
      const epoch = (sendObservationEpochRef.current.get(entry.key) ?? 0) + 1;
      sendObservationEpochRef.current.set(entry.key, epoch);
      pendingReceiptReadsRef.current.set(entry.key, epoch);
      try {
        if (entry.backendId && entry.backendId !== entryBackend) throw new Error("original operation owner changed");
        let response = await send("chat.operation.get", {
          sessionKey: entry.key, idempotencyKey: entry.idem,
          ...(usesChatOperationKind(chatBackendDescriptorsRef.current, entryBackend)
            ? { operationKind: entry.selection?.length ? "plugin-selection" : "chat" } : {}),
        });
        let reconciled = false;
        if (sendObservationEpochRef.current.get(entry.key) !== epoch) return;
        const beforeRecovery = readPendingTrackedSends().find(item => item.key === entry.key && item.idem === entry.idem);
        if (!beforeRecovery) return;
        if (entry.backendId && entry.backendId !== backendOfSession(entry.key)) throw new Error("original operation owner changed");
        if (pollOperationId && (!supportsAuthoritativeOperationRecovery(chatBackendDescriptorsRef.current, backendOfSession(entry.key))
          || response?.payload?.stateAuthority !== "native-service" || response.payload.status !== "found")) return;
        if (!pollOperationId && response?.payload?.status === "unresolved" && response.payload.canReconcile === true && !beforeRecovery.accepted) {
          // The owner must persist a fence before proving non-admission. A
          // missing lookup or an already accepted operation never unlocks it.
          response = await send("chat.operation.reconcile", {
            sessionKey: entry.key, idempotencyKey: entry.idem, createdAt: entry.at,
          });
          reconciled = true;
        }
        // A newer query or live uncertainty event supersedes an older lookup.
        if (sendObservationEpochRef.current.get(entry.key) !== epoch) return;
        // Do not apply an old lookup after a matching terminal event removed it.
        const currentEntry = readPendingTrackedSends().find(item => item.key === entry.key && item.idem === entry.idem);
        if (!currentEntry) return;
        if (entry.backendId && entry.backendId !== backendOfSession(entry.key)) throw new Error("original operation owner changed");
        const terminal = terminalObservedSendRef.current.get(entry.key);
        const terminalObserved = currentEntry.terminalObserved === true || (!!terminal && terminal.operationId === entry.idem
          && terminal.backendId === entry.backendId && terminal.backendId === backendOfSession(entry.key)
          && terminal.agentId === agentOf(entry.key));
        const authoritativeOwner = !!entry.backendId
          && supportsAuthoritativeOperationRecovery(chatBackendDescriptorsRef.current, entry.backendId);
        const observation = classifyChatSendObservation(response?.payload, currentEntry.accepted === true,
          terminalObserved, reconciled, authoritativeOwner && response?.payload?.stateAuthority === "native-service");
        if (observation.accepted && !currentEntry.accepted) acceptTrackedSend(entry.key, entry.idem);
        // A healthy stream owns the live controls and history. Background
        // reads only settle a terminal or restore a previously uncertain run.
        if (pollOperationId && observation.state !== "terminal"
          && (observation.state !== "active" || (!terminalObserved && runStatusBySessionRef.current.get(entry.key) !== "needs_verification"))) return;
        if (observation.state === "verification") throw new Error("operation unresolved");
        const statsKey = `${entry.key}\0${entry.idem}`;
        const telemetry = observation.state === "terminal" ? telemetrySends.get(statsKey)
          ?? restoreChatTelemetryOperation(pendingChatSendStore.telemetryId(entry.idem)) : undefined;
        if (observation.state === "terminal") {
          const run = response.payload.run;
          if (telemetry && response.payload.stateAuthority === "native-service") {
            if (run?.status === "completed") telemetry.finish("success", undefined, {
              runtimeType: runtimeTelemetryType(run.runtimeTurnRef?.runtime ?? run.runtimeSessionRef?.runtime),
              providerId: "unknown", modelId: "unknown",
            });
            else if (run?.status === "failed" || run?.status === "interrupted") telemetry.finish("error", run.errorCode);
            else if (["canceled", "aborted", "cancelled"].includes(run?.status)) telemetry.finish("canceled");
          }
          if (!forgetPendingTrackedSend(entry.key, entry.idem)) throw new Error("operation tracking unavailable");
        }
        const pendingStop = nativeStopsRef.current.get(entry.key);
        const stoppingOriginal = pendingStop?.idempotencyKey === entry.idem && pendingStop.backendId === backendOfSession(entry.key);
        if (observation.state === "terminal" && stoppingOriginal) clearNativeStop(pendingStop);
        if (response?.payload?.status === "not_admitted" && !observation.accepted) {
          const draft = pendingSendDraftRef.current.get(statsKey);
          telemetrySends.delete(statsKey);
          const resend = !stoppingOriginal && draft && (!draft.recoveryRetry || userRequestedCheck);
          let restored = false;
          if (resend) {
            pendingSendDraftRef.current.delete(statsKey);
            optimisticHistoryRef.current.forget(entry.key, entry.idem);
            // A fresh key is required: reconciliation permanently fenced the
            // original operation. Put its exact input ahead of newer queued work.
            const queueId = crypto.randomUUID();
            retainTelemetryOperation(telemetrySends, `queue:${queueId}`, telemetry);
            sendQueueRef.current.set(entry.key, [{ id: queueId, text: draft.text, atts: draft.atts,
              recovery: { backendId: entry.backendId || backendOfSession(entry.key),
                isSlash: draft.isSlash, displayText: draft.displayText } }, ...(sendQueueRef.current.get(entry.key) ?? [])]);
            setQueueTick((previous: any) => previous + 1);
          } else {
            telemetry?.finish("error");
            restored = restoreRejectedSend(entry.idem, entry.key);
          }
          if (activeKeyRef.current === entry.key) {
            const notice = { text: tRef.current(resend ? "chat.resendingUnsentMessage"
              : restored ? "chat.unsentMessageRestored" : "chat.messageNotSent"), kind: "success" as const };
            setToast(notice);
            setTimeout(() => setToast((current: any) => current === notice ? null : current), 7000);
          }
        }
        if (observation.state === "active" && currentEntry.terminalObserved) {
          if (!authoritativeOwner
            || !pendingChatSendStore.clearTerminalObservation(entry.key, entry.idem, entry.backendId ?? backendOfSession(entry.key))) {
            throw new Error("operation tracking unavailable");
          }
        }
        if (terminal?.operationId === entry.idem
          && (observation.state === "terminal" || observation.state === "active")) {
          if (terminal.timer) clearTimeout(terminal.timer);
          terminalObservedSendRef.current.delete(entry.key);
        }
        if (observation.state === "terminal") {
          if (response.payload.stateAuthority === "native-service") telemetrySends.delete(statsKey);
          const timeline = liveTimelinesRef.current.get(entry.key);
          if (timeline && !["done", "error"].includes(timeline.status)) {
            const status = response.payload.run?.status;
            timelineFeed(entry.key, status === "completed" ? { kind: "final", text: "" }
              : status === "failed" ? { kind: "error", message: "" } : { kind: "aborted" });
          }
          const steps = liveTimelinesRef.current.get(entry.key)?.steps;
          updateSessionMessages(entry.key, (previous: any) => settlePendingAssistant(previous, steps));
          liveToolsRef.current.delete(entry.key);
          pendingThinkingRef.current.delete(entry.key);
          const durableProgress = progressCardsRef.current.get(entry.key);
          if (durableProgress) pendingPlanRef.current.set(entry.key, progressCardPlan(durableProgress));
          else pendingPlanRef.current.delete(entry.key);
          replacePendingPrompts(entry.key, []);
          liveTextRef.current.delete(entry.key);
          steerTextBaselineRef.current.delete(entry.key);
        }
        if (observation.state === "active") runStatusBySessionRef.current.set(entry.key, response.payload.run.status);
        markInFlight(entry.key, observation.state !== "terminal");
        setVerificationKeys((previous: any) => {
          if (!previous.has(entry.key)) return previous;
          const next = new Set(previous); next.delete(entry.key); return next;
        });
        if (activeKeyRef.current === entry.key) {
          setSending(inFlightRef.current.has(entry.key));
          void loadHistory(entry.key, { refresh: true });
        }
      } catch {
        // not_found, unknown status and failed observation never authorize replay.
        if (pollOperationId || sendObservationEpochRef.current.get(entry.key) !== epoch
          || !readPendingTrackedSends().some(current => current.key === entry.key && current.idem === entry.idem)) return;
        runStatusBySessionRef.current.set(entry.key, "needs_verification");
        const terminal = terminalObservedSendRef.current.get(entry.key);
        const sameTerminal = terminal?.operationId === entry.idem && terminal.backendId === entry.backendId
          && terminal.backendId === backendOfSession(entry.key) && terminal.agentId === agentOf(entry.key);
        if (sameTerminal && !terminal.timer && terminal.attempts < 3) {
          const delay = [100, 400, 1600][terminal.attempts++];
          terminal.timer = setTimeout(() => {
            terminal.timer = null;
            if (terminalObservedSendRef.current.get(entry.key) !== terminal
              || terminal.backendId !== backendOfSession(entry.key) || terminal.agentId !== agentOf(entry.key)
              || !readPendingTrackedSends().some(current => current.key === entry.key && current.idem === entry.idem
                && current.backendId === terminal.backendId)) return;
            void verifyTrackedSendRef.current?.(entry.key);
          }, delay);
        }
        markInFlight(entry.key, true);
        setVerificationKeys((previous: any) => new Set(previous).add(entry.key));
        if (activeKeyRef.current === entry.key) {
          setSending(inFlightRef.current.has(entry.key));
          // An idle history observer requests verification too. Refreshing
          // history on an unresolved lookup would feed that observer forever;
          // only a resolved observation or a separate history event refreshes.
        }
      } finally {
        if (pendingReceiptReadsRef.current.get(entry.key) === epoch) pendingReceiptReadsRef.current.delete(entry.key);
      }
    }));
  }, [send, markInFlight, loadHistory, backendOfSession, timelineFeed, updateSessionMessages, replacePendingPrompts, clearNativeStop]);
  verifyTrackedSendRef.current = verifyPendingTrackedSends;

  const requestNativeStop = useCallback(async function checkStop(target: PendingNativeChatStop, observeOnly: boolean): Promise<"failed" | void> {
    const { key, backendId, ...identity } = target;
    if (nativeStopsRef.current.get(key) !== target || stopRequestsRef.current.has(key)
      || backendOfSession(key) !== backendId || !sessionSupportsDurableStop(key)) return;
    stopRequestsRef.current.add(key);
    try {
      const { payload } = await send("chat.abort", { sessionKey: key, expectedBackendId: backendId,
        ...identity, ...(observeOnly ? { observeOnly: true } : {}) });
      if (backendOfSession(key) !== backendId || !sessionSupportsDurableStop(key) || nativeStopsRef.current.get(key) !== target
        || !nativeChatStopIsTerminal(payload, target)) return;
      const tracked = readPendingTrackedSends().find(entry => entry.key === key);
      if (tracked && tracked.idem === target.idempotencyKey) {
        void verifyPendingTrackedSends(key);
        return;
      }
      clearNativeStop(target);
      const observedRun = observedNativeRunBySessionRef.current.get(key);
      if (!tracked && (!observedRun || observedRun === payload.runId)) {
        observedNativeRunBySessionRef.current.delete(key);
        markInFlight(key, false);
        const timeline = liveTimelinesRef.current.get(key);
        if (timeline && timeline.nativeRunId === payload.runId && !["done", "error"].includes(timeline.status)) {
          timelineFeed(key, payload.runStatus === "completed" ? { kind: "final", text: "" }
            : payload.runStatus === "failed" ? { kind: "error", message: "" } : { kind: "aborted" }, payload.runId);
        }
        updateSessionMessages(key, (previous: any) => settlePendingAssistant(previous,
          liveTimelinesRef.current.get(key)?.steps, payload.runId));
        replacePendingPrompts(key, []);
        if (activeKeyRef.current === key) setSending(false);
      }
      if (activeKeyRef.current === key) void loadHistory(key, { refresh: true });
    } catch (error) {
      // Only a definite rejection of the initial action permits another Stop.
      const failure = error as { requestNotSent?: boolean; receiptUncertain?: boolean; code?: string };
      if (!observeOnly && !failure?.receiptUncertain
        && (failure?.requestNotSent || failure?.code === "WORK_RUN_CONTROL_MISMATCH")
        && clearNativeStop(target)) {
        setError({ sessionKey: key, stopFailed: true, message: tRef.current("chat.stopFailed", {
          msg: tRef.current(failure.requestNotSent ? "chat.notConnected" : "chat.stopTargetUnavailable"),
        }) });
        return "failed";
      }
      // A failed transport response does not prove the original turn stopped.
      // Keep its identity for a live terminal event, reconnect or manual check.
    } finally {
      stopRequestsRef.current.delete(key);
      if (!observeOnly && nativeStopsRef.current.get(key) === target) void checkStop(target, true);
    }
  }, [send, backendOfSession, sessionSupportsDurableStop, clearNativeStop, verifyPendingTrackedSends, markInFlight, timelineFeed,
    updateSessionMessages, replacePendingPrompts, loadHistory, setError]);

  return {
    verifyPendingTrackedSends,
    requestNativeStop,
  };
}
