"use strict";

const { truncateUtf8 } = require("./context-compiler");
const { SECRET_REFERENCE_PATTERN } = require("../core/chat-secret-contract");
const { extractBorrowedMemoryRefs } = require("./shoggoth-memory/borrowed-memory-provenance.cjs");
const { lexicalTerms } = require("./conversation-recall-index");
const { fail, isLocalSource, isComposioWatchContinuation } = require("./condition-watch-protocol");

function publishedHit(watch, row, store) {
  const notice = row.content.proactiveNotice;
  if (
    notice?.watchId !== watch.id ||
    !require("./notice-delivery-controller").isPublishedNoticeEvent(row)
  )
    return;
  const hit = store.event(notice.id.slice("notice-".length));
  const { target } = watch;
  if (
    hit?.state === "published" &&
    hit.watchId === watch.id &&
    hit.target.kind === "chat" &&
    hit.target.profileId === target.profileId &&
    hit.target.sessionId === target.sessionId &&
    hit.target.sessionKey === target.sessionKey &&
    hit.receipt?.kind === "chat" &&
    hit.receipt.messageId === row.id &&
    (!hit.evidence?.resource?.scope || hit.evidence.resource.scope === watch.binding?.scope) &&
    (hit.dailyStats ? hit.batch.until : hit.createdAt) === row.occurredAt
  )
    return hit;
}

const quotePrefix = /^(?:> ?[^\n]*(?:\n|$))+/u;
const quoteText = (match) => match[0].replace(/^> ?/gmu, "").trim();

// A quoted publication can narrow the target of a mutation. It cannot grant
// consent. Verify the actual delivery in this chat before using that link.
function quotedWatch({ transcripts, store, recallPolicy }, target) {
  if (target.kind !== "chat" || !target.messageId) return null;
  const { profileId, sessionId, messageId } = target;
  const user = transcripts.getEvent(profileId, sessionId, messageId);
  if (!user?.content?.text?.startsWith(">")) return null;
  const content = user.content.contextRef
    ? transcripts.contextEventView(profileId, sessionId, user).content
    : user.content;
  const match = content.text.match(quotePrefix);
  if (!match) return null;
  const text = quoteText(match);
  const rows = transcripts
    .eventsView(profileId, sessionId)
    .filter(
      (row) => row.seq < user.seq && row.kind === "assistant" && row.content?.text?.trim() === text,
    );
  if (!rows.some((row) => row.content.proactiveNotice?.kind === "condition_watch")) return null;
  if (rows.length !== 1) fail("WATCH_SETUP_AMBIGUOUS");
  const [parent] = rows;
  const policy = recallPolicy?.snapshot(profileId);
  if (
    parent.contextExcluded ||
    parent.content.redacted ||
    parent.content.borrowedMemoryDerived ||
    extractBorrowedMemoryRefs(parent).length ||
    (policy && !policy.isEventVisible(parent))
  )
    fail("WATCH_ACCESS_DENIED");
  const watch = store.require(parent.content.proactiveNotice.watchId, target);
  const hit = publishedHit(watch, parent, store);
  if (!hit) fail("WATCH_SETUP_STALE");
  return { watch, version: hit.version };
}

function visibleWatchEvent(event, target, transcripts, policy) {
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
    store,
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
  const visible = (event) => visibleWatchEvent(event, target, transcripts, policy);
  const ids = new Set(
    [...(target.sourceMessageIds || []), target.messageId, target.updateMessageId].filter(Boolean),
  );
  const anchors = [];
  for (const id of ids) {
    let occurredAt;
    if (!group) {
      const row = transcripts.getEvent(target.profileId, target.sessionId, id);
      if (!visible(row)) fail("WATCH_TARGET_INVALID");
      if (isComposioWatchContinuation(row.content)) continue;
      occurredAt = row.occurredAt;
    }
    const msg = setupRequests.message(target, id, "conversation");
    anchors.push({
      id,
      seq: msg.seq,
      occurredAt,
      text: excerpt(msg.text, Math.min(4096, Math.floor(16384 / ids.size))),
    });
  }
  anchors.sort((a, b) => a.seq - b.seq);
  if (!anchors.length) return { agent, requests: [], dialogue: [] };
  const requests = anchors.map((row) => row.text);
  if (requestsOnly) return { requests };
  const first = anchors[0].seq;
  const last = anchors.findLast((row) => row.id !== target.updateMessageId)?.seq ?? first;
  // Earlier deliveries must keep their original conversation fingerprints.
  // New runs see decisions up to admission, including replies after the hit.
  const linked =
    !group &&
    definition.action === "agent_run" &&
    (event.execution?.replyVersion === 1 || (!event.execution && !event.review));
  const setupEnd = linked
    ? (anchors.find((row) => row.id === target.messageId)?.seq ?? first)
    : last;
  const through =
    linked && Number.isSafeInteger(event.execution?.throughSeq)
      ? Infinity
      : (event.batch?.until ?? event.createdAt);
  const timeline = group ? null : transcripts.eventsView(target.profileId, target.sessionId);
  // Parallel results can be backdated to the trigger time. Never let a
  // later append invalidate another hit's already selected context.
  const endSeq =
    event.execution?.throughSeq ??
    (group
      ? groups.store.lastMessageSeqAt(target.groupId, through)
      : (timeline.findLast((row) => row.occurredAt <= through)?.seq ?? 0));
  const replyEnd = event.execution?.replyThroughSeq ?? endSeq;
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
  // Keep short replies (including refusals) that share no keywords with the
  // original assignment. Only a published, same-watch message can anchor one.
  const directReplies = new Set();
  const replyTo = new Map();
  const replyRefs = new Map();
  const elsewhere = new Set();
  if (!group && definition.action === "agent_run") {
    // The desktop transmits a quote as a Markdown block. Link it only to a
    // unique, visible publication in this chat. Never treat it as new consent.
    const published = new Map();
    const candidates = [];
    let previous;
    // Quotes may refer to a much older offer. Read journal metadata in order,
    // but resolve receipts and authored text only for relevant references.
    for (const row of linked ? timeline : window) {
      if (linked && row.seq > replyEnd) break;
      if (!["assistant", "user"].includes(row.kind) || row.content?.phase === "commentary")
        continue;
      if (row.kind === "assistant") {
        previous = null;
        if (
          !row.content?.proactiveNotice ||
          (!linked && !visible(row)) ||
          !require("./notice-delivery-controller").isPublishedNoticeEvent(row)
        )
          continue;
        const text = row.content.text?.trim();
        if (!text) continue;
        published.set(text, published.has(text) ? null : row);
        if (linked) previous = row;
        else if (row.content.proactiveNotice.watchId === watch.id) {
          previous = row;
          directReplies.add(row.id);
        }
        continue;
      }
      if (linked && (row.seq <= first || ids.has(row.id))) {
        previous = null;
        continue;
      }
      const content =
        linked && row.content?.contextRef && row.content?.text?.startsWith(">") && visible(row)
          ? transcripts.contextEventView(target.profileId, target.sessionId, row).content
          : row.content;
      const match = content?.text?.match(quotePrefix);
      const parent = match ? published.get(quoteText(match)) : previous;
      previous = null;
      if (linked) {
        // During a running job only an explicit reference to an earlier
        // offer can change the reply. New unrelated turns stay out of it.
        if (row.seq > endSeq && (!match || !parent || parent.seq > endSeq)) continue;
        if (!parent || parent.content.proactiveNotice.watchId !== watch.id) {
          if (match || parent) elsewhere.add(row.id);
          continue;
        }
        candidates.push({ row, parent, kind: match ? "quote" : "adjacent" });
        continue;
      }
      if (parent && directReplies.has(parent.id)) {
        directReplies.add(row.id);
        replyTo.set(row.id, parent);
      }
    }
    if (linked) {
      const recent = new Set(window.map((row) => row.id));
      const quoted = new Set();
      for (const { row, parent, kind } of candidates.reverse()) {
        const { id } = row;
        // Prefer a later explicit answer over mere proximity to that offer.
        const hit =
          replyRefs.size < 5 &&
          !(kind === "adjacent" && quoted.has(parent.id)) &&
          row.runId &&
          visible(row) &&
          visible(parent) &&
          publishedHit(watch, parent, store);
        if (!hit) {
          elsewhere.add(id);
          continue;
        }
        if (kind === "quote") quoted.add(parent.id);
        replyTo.set(id, parent);
        replyRefs.set(id, {
          kind,
          messageId: id,
          seq: row.seq,
          occurredAt: row.occurredAt,
          parentId: parent.id,
          watchId: watch.id,
          eventId: hit.id,
          version: hit.version,
          observedAt: hit.createdAt,
        });
        directReplies.add(id);
        if (!recent.has(id)) window.push(row);
      }
      window.sort((a, b) => a.seq - b.seq);
    }
  }
  // A follow-up such as “按刚才说的盯着它” points directly to the preceding exchange.
  let preceding = requests.some((text) =>
    /刚才|刚说|前面说|上面提|这件事|刚讨论|as (?:we )?discussed|what we discussed/iu.test(text),
  )
    ? 2
    : 0;
  let ordinary = 0;
  for (let i = window.length - 1; i >= 0; i--) {
    const row = window[i];
    if (ids.has(row.id) || row.contextExcluded || elsewhere.has(row.id)) continue;
    const reply = replyRefs.get(row.id);
    if (!reply && (ordinary >= 6 || (row.seq > last && ordinary >= 3))) continue;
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
        row.kind === "assistant" &&
        (directReplies.has(row.id) ||
          (linked &&
            row.content?.proactiveNotice &&
            visible(row) &&
            publishedHit(watch, row, store)))
      ) {
        const text = excerpt(row.content.text, 1024);
        if (text) {
          dialogue.unshift({ role: "assistant", text });
          ordinary++;
        }
        continue;
      }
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
      (directReplies.has(row.id) ||
        pointsHere ||
        (row.seq > first && row.seq < setupEnd) ||
        relatedRuns.has(row.runId) ||
        lexicalTerms(text).some((word) => topics.has(word)))
    ) {
      const parent = replyTo.get(row.id);
      dialogue.unshift({
        role,
        text,
        ...(parent && { inReplyTo: excerpt(parent.content.text, 512) }),
        ...(reply && { reply }),
      });
      if (!reply) ordinary++;
      if (row.runId) relatedRuns.add(row.runId);
    }
  }
  return {
    agent,
    requests,
    dialogue,
    ...(linked && {
      requestRefs: anchors.map(({ id, seq, occurredAt }) => ({ messageId: id, seq, occurredAt })),
    }),
  };
}

// Re-check the pending reply independently of the immutable WorkRun input.
// Do not expand old publications, recovered legacy prompts or file repairs.
function newWatchReplies(watch, host, event) {
  const { execution } = event;
  if (
    event.review?.mode !== "agent_run" ||
    execution?.replyVersion !== 1 ||
    event.supplementOf ||
    watch.definition.delivery?.onlyOriginal ||
    execution.originalLength === event.review.note?.length
  )
    return;
  const cursor = execution.replyThroughSeq ?? execution.throughSeq;
  const timeline = host.transcripts.eventsView(watch.target.profileId, watch.target.sessionId);
  if (timeline.length <= cursor) return;
  const last = timeline.findLast(
    (row) => row.seq > cursor && row.kind === "user" && row.content?.text?.startsWith(">"),
  );
  if (!last) return;
  const replyThroughSeq = last.seq;
  const conversation = watchConversation(watch, host, {
    ...event,
    execution: { ...execution, replyThroughSeq },
  });
  const changes = conversation.dialogue.filter(
    (d) => d.reply?.kind === "quote" && d.reply.seq > cursor,
  );
  if (changes.length) return { conversation, changes, replyThroughSeq };
}

module.exports = { watchConversation, newWatchReplies, quotedWatch, visibleWatchEvent };
