"use strict";
const { normalizePagePart, pageSummaryFallbackText } = require("../agent-service/page-contract");

function legacyUiFallbackText(part) {
  const title =
    typeof part?.title === "string" && part.title.trim() ? part.title.trim() : "交互卡片";
  const summary = typeof part?.summary === "string" ? part.summary.trim() : "";
  return summary ? `[交互卡片：${title}] ${summary}` : `[交互卡片：${title}]`;
}

function legacyUiFallbackPart(part, fallbackSegmentId) {
  const segmentId =
    typeof part?.segmentId === "string" && part.segmentId ? part.segmentId : fallbackSegmentId;
  return {
    type: "text",
    text: legacyUiFallbackText(part),
    ...(segmentId ? { segmentId } : {}),
    ...(typeof part?.sourceEventId === "string" && part.sourceEventId
      ? { sourceEventId: part.sourceEventId }
      : {}),
  };
}

function stateFor(state, runId) {
  if (!state.nativeContent)
    state.nativeContent = { runId, parts: [], byId: new Map(), hasUi: false };
  if (state.nativeContent.runId !== runId) throw new Error("Native UI Run identity changed");
  return state.nativeContent;
}

function reduceNativeContent(state, runId, event) {
  const view = stateFor(state, runId),
    payload = event.payload || {};
  let part;
  if (event.type === "page_artifact") {
    part = normalizePagePart(payload.part);
    if (
      part.sourceEventId !== payload.sourceEventId ||
      part.segmentId !== payload.segmentId ||
      !Number.isSafeInteger(payload.transcriptSeq) ||
      payload.transcriptSeq < 1
    )
      throw new Error("Native Page source mismatch");
    view.hasUi = true;
  } else if (event.type === "ui_artifact") {
    // Legacy nativeChatUiV1 artifact events degrade to readable plain text.
    const segmentId =
      payload.segmentId ||
      payload.part?.segmentId ||
      `native-legacy-ui:${runId}:${view.parts.length}`;
    part = legacyUiFallbackPart(payload.part || payload, segmentId);
  } else if (["text.delta", "text"].includes(event.type)) {
    const segmentId = payload.segmentId || `native-text:${runId}:legacy`;
    const previous = view.byId.get(segmentId);
    part = {
      type: "text",
      segmentId,
      text:
        event.type === "text.delta"
          ? `${previous?.text || ""}${payload.delta || ""}`
          : payload.text || "",
      ...(payload.phase === "commentary" || previous?.activity ? { activity: true } : {}),
      ...(event.type === "text" && payload.inspirationCitations?.length
        ? { inspirationCitations: payload.inspirationCitations }
        : {}),
      ...(typeof payload.sourceEventId === "string"
        ? { sourceEventId: payload.sourceEventId }
        : {}),
    };
    if (part.inspirationCitations?.length) view.hasUi = true;
  } else return view;
  const index = view.parts.findIndex((value) => value.segmentId === part.segmentId);
  if (index < 0) view.parts.push(part);
  else view.parts[index] = part;
  view.byId.set(part.segmentId, part);
  return view;
}

function projectNativeContent(view) {
  return view.parts.map((part) => {
    if (part?.type === "ui_artifact") {
      return legacyUiFallbackPart(part);
    }
    return structuredClone(part);
  });
}

function nativeHistoryContent(messages, runId) {
  const parts = [],
    seen = new Set();
  let hasUi = false;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const [index, raw] of (message.content || []).entries()) {
      if (!["text", "ui_artifact", "page_artifact"].includes(raw?.type)) continue;
      const fallbackId = `native-history:${message.id}:${index}`;
      const part =
        raw.type === "page_artifact"
          ? normalizePagePart(raw)
          : raw.type === "ui_artifact"
            ? legacyUiFallbackPart(raw, fallbackId)
            : { ...raw, segmentId: raw.segmentId || fallbackId };
      if (seen.has(part.segmentId)) continue;
      seen.add(part.segmentId);
      parts.push(part);
      hasUi ||= part.type === "page_artifact" || Boolean(part.inspirationCitations?.length);
    }
  }
  return { runId, parts, hasUi };
}

function projectNativeHistory(messages) {
  return messages.map((message) => ({
    ...message,
    content: message.content.map((part) => {
      if (part?.type === "page_artifact") {
        return normalizePagePart(part);
      }
      if (part?.type === "ui_artifact") {
        return legacyUiFallbackPart(part);
      }
      return part;
    }),
  }));
}

function nativePartSummaryText(part) {
  if (part?.type === "page_artifact") return pageSummaryFallbackText(part);
  if (part?.type === "ui_artifact") return legacyUiFallbackText(part);
  return part?.text || "";
}

module.exports = {
  reduceNativeContent,
  projectNativeContent,
  nativeHistoryContent,
  projectNativeHistory,
  nativePartSummaryText,
};
