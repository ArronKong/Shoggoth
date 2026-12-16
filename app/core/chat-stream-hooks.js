"use strict";

// Chat and the companion project the same runtime updates. Session routing,
// approval ownership and delivery stay with each transport.
function createChatStreamHooks(chatEvent, runId, onProgress) {
  const replyPhase = (state, meta) =>
    state === "delta" && ["commentary", "final_answer"].includes(meta?.replyPhase)
      ? { replyPhase: meta.replyPhase }
      : {};
  const emitMessage = (state, text, meta) =>
    chatEvent(
      state,
      {
        ...replyPhase(state, meta),
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text,
              ...(state === "interim" && typeof meta?.activityId === "string"
                ? { activity: true, segmentId: meta.activityId }
                : {}),
            },
          ],
          timestamp: Date.now(),
          ...(meta?.displayId
            ? { shoggoth: { nativeUiVersion: 1, displayId: meta.displayId, runId: meta.runId } }
            : {}),
          ...(meta?.usage ? { usage: meta.usage } : {}),
          ...(meta?.model ? { model: meta.model } : {}),
          ...(["cron", "inspiration"].includes(meta?.notificationCategory)
            ? { shoggoth: { source: meta.notificationCategory } }
            : {}),
        },
      },
      meta?.runId ?? runId ?? null,
    );
  return {
    nativeContent: (state, parts, meta) => {
      if (!["delta", "final", "interim", "aborted"].includes(state) || !Array.isArray(parts))
        return;
      chatEvent(
        state,
        {
          ...replyPhase(state, meta),
          message: {
            role: "assistant",
            content: parts,
            timestamp: Date.now(),
            shoggoth: { nativeUiVersion: 1, runId: meta.runId, displayId: meta.displayId },
            ...(meta.errorMessage ? { errorMessage: meta.errorMessage } : {}),
            ...(typeof meta.errorCode === "string" ? { errorCode: meta.errorCode } : {}),
          },
        },
        meta.runId,
      );
      // A structured message carries its own commentary, so it does not
      // produce a standalone interim chat bubble. Only notify the local
      // observer on completion, never for a partial word or a history replay.
      if (onProgress && state === "delta" && meta.sealedActivityId) {
        const part = parts.find(
          (p) => p?.type === "text" && p.activity === true && p.segmentId === meta.sealedActivityId,
        );
        if (part)
          onProgress({
            event: "chat",
            payload: { state: "interim", message: { role: "assistant", content: [part] } },
          });
      }
    },
    accepted: () => chatEvent("accepted", {}),
    delta: (text, meta) => emitMessage("delta", text, meta),
    final: (text, errored, meta) => {
      if (errored === true) chatEvent("error", { errorMessage: text });
      else if (meta?.stopReason === "aborted" || meta?.stopReason === "cancelled")
        emitMessage("aborted", text, meta);
      else if (meta?.outputDisposition === "silent")
        chatEvent("final", { outputDisposition: "silent" }, meta.runId);
      else emitMessage("final", text, meta);
    },
    interim: (text, meta) => emitMessage("interim", text, meta),
    error: (msg, meta) =>
      chatEvent("error", {
        errorMessage: msg,
        ...(typeof meta?.code === "string" ? { errorCode: meta.code } : {}),
        ...(typeof meta?.runId === "string" ? { nativeRunId: meta.runId } : {}),
        ...(Number.isSafeInteger(meta?.requiredInputTokens) && meta.requiredInputTokens > 0
          ? { requiredInputTokens: meta.requiredInputTokens }
          : {}),
        ...(meta?.admissionAccepted === false ? { admissionAccepted: false } : {}),
        ...(meta?.receiptUncertain === true ? { receiptUncertain: true } : {}),
      }),
    thinking: (text) => chatEvent("thinking", { thinking: text }),
    plan: (entries) => chatEvent("plan", { plan: entries }),
    status: (data) =>
      chatEvent("status", {
        statusKind: data?.kind,
        text: data?.text,
        ...(typeof data?.nativeRunId === "string" ? { nativeRunId: data.nativeRunId } : {}),
        ...(typeof data?.steer === "boolean" && data?.nativeRunId ? { steer: data.steer } : {}),
        ...(typeof data?.reason === "string" ? { reason: data.reason } : {}),
        ...(Number.isSafeInteger(data?.queuedAt) ? { queuedAt: data.queuedAt } : {}),
        ...([
          "preparing",
          "context",
          "compacting",
          "capabilities",
          "connecting",
          "reconnecting",
          "restoring",
          "opening",
          "waiting",
        ].includes(data?.stage)
          ? { stage: data.stage }
          : {}),
      }),
  };
}

module.exports = { createChatStreamHooks };
