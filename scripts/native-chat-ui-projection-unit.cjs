#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict"),
  { test } = require("node:test");
const { ChatUiTextProjection } = require("../app/agent-service/chat-ui-text-projection");
const {
  reduceNativeContent,
  projectNativeContent,
  nativeHistoryContent,
  projectNativeHistory,
} = require("../app/core/native-chat-ui-projection");
const { encodeNativeChatFrames, MAX_FRAME } = require("../app/core/native-chat-ui-frames");
const pagePart = (number = 1) => ({
  type: "page_artifact",
  schemaVersion: 1,
  pageId: `page-${number}`,
  revision: 1,
  sourceEventId: `source-${number}`,
  segmentId: `segment-${number}`,
  title: `页面${number}`,
  summary: "中文说明",
  width: "wide",
  lang: "zh",
});
test("runtime item crossing two page publications keeps text prefixes in canonical order", () => {
  const buffer = new ChatUiTextProjection(),
    state = {};
  const apply = (type, payload) => reduceNativeContent(state, "run-1", { type, payload });
  const text = (type, payload) =>
    apply(type, buffer.observe("run-1", type, { itemId: "one-item", ...payload }));
  const publish = (number) => {
    buffer.flush("run-1", `publication-${number}`, (value) => {
      apply("text", value);
      return value;
    });
    const p = pagePart(number);
    apply("page_artifact", {
      part: p,
      sourceEventId: p.sourceEventId,
      segmentId: p.segmentId,
      transcriptSeq: number,
    });
  };
  text("text.delta", { delta: "前文" });
  publish(1);
  text("text.delta", { delta: "中间" });
  publish(2);
  text("text.delta", { delta: "后文" });
  text("text", { text: "前文中间后文", phase: "final_answer" });
  assert.deepEqual(
    projectNativeContent(state.nativeContent).map((p) => p.text || p.pageId),
    ["前文", "page-1", "中间", "page-2", "后文"],
  );
  publish(2);
  assert.equal(state.nativeContent.parts.length, 5);
});
test("the first delta keeps its runtime item phase without marking other items or runs", () => {
  const buffer = new ChatUiTextProjection();
  buffer.observe("run", "text", {
    method: "item/started",
    itemId: "answer",
    text: "",
    itemPhase: "final_answer",
  });
  assert.equal(
    buffer.observe("run", "text.delta", { itemId: "answer", delta: "答" }).phase,
    "final_answer",
  );
  assert.equal(
    buffer.observe("run", "text.delta", { itemId: "later", delta: "说明" }).phase,
    undefined,
  );
  assert.equal(
    buffer.observe("another", "text.delta", { itemId: "answer", delta: "未分类" }).phase,
    undefined,
  );
});
test("already committed commentary is not appended a second time on a publication", () => {
  const buffer = new ChatUiTextProjection();
  buffer.observe("run", "text", { itemId: "first", text: "说明", phase: "commentary" });
  let count = 0;
  buffer.flush("run", "pub", () => {
    count++;
  });
  assert.equal(count, 0);
  assert.equal(
    buffer.observe("run", "text.delta", { itemId: "second", delta: "回答" }).segmentId,
    "native-text:run:2",
  );
});
test("public progress survives native pages and canonical history without marking the final answer", () => {
  const state = {};
  const apply = (type, payload) => reduceNativeContent(state, "run", { type, payload });
  apply("text", { segmentId: "note", text: "核对官方配额", phase: "commentary" });
  const page = pagePart();
  apply("page_artifact", {
    part: page,
    sourceEventId: page.sourceEventId,
    segmentId: page.segmentId,
    transcriptSeq: 2,
  });
  apply("text", { segmentId: "answer", text: "最终答案", phase: "final_answer" });
  const live = projectNativeContent(state.nativeContent);
  assert.equal(live[0].activity, true);
  assert.equal(live[2].activity, undefined);
  const view = nativeHistoryContent([{ id: "run", role: "assistant", content: live }], "run");
  assert.deepEqual(projectNativeContent(view), live);
});
test("canonical history deduplicates exact segments, retains page-only output, and degrades legacy ui_artifact to text", () => {
  const p = pagePart();
  const view = nativeHistoryContent(
    [
      { id: "one", role: "assistant", content: [p] },
      { id: "same", role: "assistant", content: [p] },
    ],
    "run",
  );
  assert.equal(view.hasUi, true);
  assert.deepEqual(view.parts, [p]);
  assert.throws(() =>
    reduceNativeContent({}, "run", {
      type: "page_artifact",
      payload: { part: p, sourceEventId: "spoof", segmentId: p.segmentId, transcriptSeq: 1 },
    }),
  );
  const legacyUi = {
    type: "ui_artifact",
    schemaVersion: 1,
    artifactId: "legacy-card",
    revision: 1,
    sourceEventId: "legacy-src",
    segmentId: "legacy-seg",
    title: "旧版卡片",
    summary: "已保留纯文本摘要",
  };
  const projected = projectNativeHistory([
    { id: "hist-1", role: "assistant", content: [legacyUi, p] },
  ]);
  assert.equal(projected[0].content[0].type, "text");
  assert.equal(projected[0].content[0].text, "[交互卡片：旧版卡片] 已保留纯文本摘要");
  assert.deepEqual(projected[0].content[1], p);
});
test("full UTF-8/JSON envelopes stay within 64 KiB and fragments reconstruct exactly", () => {
  const frame = {
    type: "event",
    event: "chat",
    payload: {
      state: "final",
      sessionKey: "agent:one:session",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "中文😀".repeat(40000) },
          ...Array.from({ length: 40 }, (_, n) => pagePart(n + 1)),
        ],
        shoggoth: { nativeUiVersion: 1, displayId: "native-run:run", runId: "run" },
      },
    },
  };
  const encoded = encodeNativeChatFrames(frame);
  assert.ok(encoded.length > 1);
  encoded.forEach((raw) => {
    assert.ok(Buffer.byteLength(raw) <= MAX_FRAME);
  });
  const body = Buffer.concat(
    encoded.map((raw) => Buffer.from(JSON.parse(raw).payload.data, "base64")),
  );
  assert.deepEqual(JSON.parse(body.toString()), frame);
  const fallback = encodeNativeChatFrames(frame, false);
  assert.equal(fallback.length, 1);
  assert.ok(Buffer.byteLength(fallback[0]) <= MAX_FRAME);
  assert.ok(JSON.parse(fallback[0]).payload.message.content.every((p) => p.type === "text"));
});
