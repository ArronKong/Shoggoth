"use strict";

const { truncateUtf8 } = require("./context-compiler");
const { SECRET_REFERENCE_PATTERN } = require("../core/chat-secret-contract");
const { extractBorrowedMemoryRefs } = require("./shoggoth-memory/borrowed-memory-provenance.cjs");
const { lexicalTerms } = require("./conversation-recall-index");
const { fail, isLocalSource, isComposioWatchContinuation } = require("./condition-watch-protocol");

// Re-read visible dialogue around the commission and up through this hit.
// The outbox stores its fingerprint, never another copy of the conversation.
function watchConversation(
  watch,
  {
    setupRequests,
    products,
    transcripts,
    groups,
    definitions,
    recallPolicy,
    projectText,
    sanitize,
  },
  event,
  requestsOnly = false,
) {
  const { target, definition, binding } = watch;
  const group = target.kind === "group";
  const profile = requestsOnly ? null : products.getAgentProfile(target.profileId);
  const docs = requestsOnly ? null : definitions?.get(target.profileId)?.documents;
  const policy =
    !group && (target.messageId || target.updateMessageId)
      ? recallPolicy?.snapshot(target.profileId)
      : null;
  const local =
    isLocalSource(definition.source) || ["filesystem", "obsidian"].includes(binding?.provider);
  function excerpt(raw, bytes) {
    if (!raw) return "";
    let text = projectText(target, raw).replace(SECRET_REFERENCE_PATTERN, "[redacted]");
    if (local) {
      for (const literal of [definition.source.path, definition.predicate.contains]) {
        if (typeof literal === "string" && literal)
          text = text.replaceAll(literal, "[local detail]");
      }
    }
    const cut = truncateUtf8(text.trim(), bytes);
    if (!cut.content || !sanitize(cut.content)) return "";
    return cut.content + (cut.truncated ? "…" : "");
  }
  const agent = requestsOnly
    ? null
    : {
        name: excerpt(profile.name || profile.agentId, 256),
        identity: excerpt(docs?.IDENTITY, 1024),
        voice: excerpt(docs?.SOUL, 1536),
      };
  if (!target.messageId && !target.updateMessageId) return { agent, requests: [], dialogue: [] };
  function visible(event) {
    if (
      !event ||
      event.contextExcluded ||
      event.content?.redacted ||
      event.content?.borrowedMemoryDerived
    )
      return false;
    const resolved = event.content?.contextRef
      ? transcripts.contextEventView(target.profileId, target.sessionId, event)
      : event;
    return (
      !extractBorrowedMemoryRefs(resolved).length &&
      (!policy ||
        (policy.isEventVisible(resolved) &&
          !(policy.hasRevocations && resolved.content?.attachments?.length)))
    );
  }
  const ids = new Set(
    [...(target.sourceMessageIds || []), target.messageId, target.updateMessageId].filter(Boolean),
  );
  const anchors = [];
  for (const id of ids) {
    if (!group) {
      const row = transcripts.getEvent(target.profileId, target.sessionId, id);
      if (!visible(row)) fail("WATCH_TARGET_INVALID");
      if (isComposioWatchContinuation(row.content)) continue;
    }
    const msg = setupRequests.message(target, id, "conversation");
    anchors.push({
      id,
      seq: msg.seq,
      text: excerpt(msg.text, Math.min(4096, Math.floor(16384 / ids.size))),
    });
  }
  anchors.sort((a, b) => a.seq - b.seq);
  if (!anchors.length) return { agent, requests: [], dialogue: [] };
  const requests = anchors.map((row) => row.text);
  if (requestsOnly) return { requests };
  const first = anchors[0].seq;
  const last = anchors.findLast((row) => row.id !== target.updateMessageId)?.seq ?? first;
  const through = event.batch?.until ?? event.createdAt;
  const timeline = group ? null : transcripts.eventsView(target.profileId, target.sessionId);
  const endSeq = group
    ? groups.store.lastMessageSeqAt(target.groupId, through)
    : (timeline.findLast((row) => row.occurredAt <= through)?.seq ?? 0);
  const before = (seq) =>
    group
      ? groups.store.listMessages({ groupId: target.groupId, beforeSeq: seq, limit: 96 }).messages
      : timeline.slice(Math.max(0, seq - 97), seq - 1);
  const earlier = before(last);
  const later =
    endSeq > last
      ? before(endSeq + 1).filter(
          (row) => row.seq > last && (row.createdAt ?? row.occurredAt) <= through,
        )
      : [];
  const window = earlier.concat(later);
  const topics = new Set(
    lexicalTerms([definition.name, definition.source.config?.repo, ...requests].join(" ")).filter(
      (word) =>
        word.length > 1 &&
        !/^(?:这个|提醒|告诉|通知|守望|关注|帮我|给我|监控|时候|please|watch|notify|when|this|the|me|you|and|for|to|in|of)$/iu.test(
          word,
        ),
    ),
  );
  const relatedRuns = new Set();
  const dialogue = [];
  // A follow-up such as “按刚才说的盯着它” points directly to the preceding exchange.
  let preceding = requests.some((text) =>
    /刚才|刚说|前面说|上面提|这件事|刚讨论|as (?:we )?discussed|what we discussed/iu.test(text),
  )
    ? 2
    : 0;
  for (let i = window.length - 1; i >= 0 && dialogue.length < 6; i--) {
    const row = window[i];
    if (row.seq > last && dialogue.length >= 3) continue;
    if (ids.has(row.id) || row.contextExcluded) continue;
    let role, raw;
    if (group) {
      if (
        (row.author.kind !== "user" && row.author.kind !== "member") ||
        row.origin?.streaming ||
        row.origin?.watchId ||
        row.originKey?.startsWith("user:agent-request:")
      )
        continue;
      role =
        row.author.kind === "user"
          ? "user"
          : row.author.memberId === target.memberId
            ? "assistant"
            : "group member";
      raw = row.body;
    } else {
      if (
        !["user", "assistant"].includes(row.kind) ||
        !row.runId ||
        row.content?.phase === "commentary" ||
        isComposioWatchContinuation(row.content) ||
        !visible(row)
      )
        continue;
      const run = products.getWorkRun(row.runId);
      if (
        run?.source !== "chat" ||
        run.sourceId !== target.sessionKey ||
        run.profileId !== target.profileId
      )
        continue;
      role = row.kind;
      if (role === "user") {
        try {
          raw = setupRequests.message(target, row.id, "conversation").text;
        } catch (error) {
          if (error.code === "WATCH_SETUP_QUOTE") continue;
          throw error;
        }
      } else {
        raw = transcripts.displayEvent(target.profileId, target.sessionId, row).content?.text;
      }
    }
    const text = excerpt(raw, 1024);
    // Setup clarifications are directly related. For earlier turns retain
    // nearby dialogue about this watch's subject, avoiding unrelated chat.
    const pointsHere = row.seq < first && preceding > 0 && text;
    if (pointsHere) preceding--;
    if (
      text &&
      (pointsHere ||
        (row.seq > first && row.seq < last) ||
        relatedRuns.has(row.runId) ||
        lexicalTerms(text).some((word) => topics.has(word)))
    ) {
      dialogue.unshift({ role, text });
      if (row.runId) relatedRuns.add(row.runId);
    }
  }
  return { agent, requests, dialogue };
}

module.exports = { watchConversation };
