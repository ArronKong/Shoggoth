"use strict";

const { digest, fail } = require("./condition-watch-protocol");
const { destinationKey } = require("./condition-watch-store");
const { isUiActionSubmission } = require("./ui-input-provenance");
const { transcriptEventId } = require("./transcript-store");

// Desktop replies prefix quoted messages with Markdown blockquote markers.
// Only the author's own prose can supply watch requirements.
function authoredText(text, includeCode = false) {
  const lines = [];
  let fence = "";
  for (const line of text.split(/\r\n?|\n/u)) {
    if (/^\s*>/u.test(line)) { lines.push(""); continue; }
    if (includeCode) { lines.push(line); continue; }
    const marker = line.match(/^\s*(\x60{3,}|~{3,})/u)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      lines.push("");
    } else if (marker) {
      fence = marker;
      lines.push("");
    } else lines.push(line);
  }
  return lines.join("\n").trim();
}

function supportsCriteria(criteria, quotes) {
  return !criteria || criteria.split(/\r?\n/u).every(line => quotes.some(quote => quote.includes(line.trim())));
}

function sourceRef(message, quote) {
  const start = message.text.indexOf(quote);
  if (start < 0 || !quote) fail("WATCH_SETUP_QUOTE");
  return { id: message.id, start, end: start + quote.length, hash: digest(quote) };
}

function replyDecision(text) {
  const reply = text.trim().replace(/[。.!！\s]+$/gu, "").toLowerCase();
  if (/^(?:算了[，, ]*)?(?:先|暂时)?(?:算了|取消(?:这个)?(?:监控|守望|帮你盯|任务)?|(?:别|不要|不用)(?:再)?(?:建|创建|开启|启用|监控)?(?:它|这个监控)?了?|不启用|不确认|停下)$/u.test(reply)
    || /^(?:cancel|stop|no|not now|do not (?:create|enable) it|don't (?:create|enable) it)$/u.test(reply)) return "cancel";
  if (/^(?:好(?:的)?|是(?:的)?|可以|行|确认|同意|启用|继续|按(?:这个|刚才|上述)(?:方案|条件)?(?:来|启用|创建)|(?:可以|确认|同意)[，, ]*(?:启用|创建|继续)(?:吧)?|yes|ok(?:ay)?|confirm|enable(?: it)?|go ahead|proceed)$/u.test(reply)) return "confirm";
  return null;
}

class WatchSetupRequests {
  constructor({ store, transcripts, groups, products, sessions }) {
    Object.assign(this, { store, transcripts, groups, products, sessions });
  }

  message(target, id, textMode = "quote") {
    if (target.kind === "group") {
      const message = this.groups.store.getMessage(id);
      if (message?.groupId !== target.groupId || message.author.kind !== "user" || message.contextExcluded
        || message.originKey.startsWith("user:agent-request:")) fail("WATCH_SETUP_QUOTE");
      return { id, seq: message.seq, ...(textMode && { text: authoredText(message.body, textMode === "conversation") }) };
    }
    const event = this.transcripts.getEvent(target.profileId, target.sessionId, id);
    const content = event?.content;
    if (event?.kind !== "user" || event.contextExcluded || content.redacted || content.inputOrigin === "system"
      || content.cronOutputVersion !== undefined || content.borrowedMemoryDerived || isUiActionSubmission(event)
      || content.transcriptType && content.transcriptType !== "steer"
      || /^(?:federation-(?:send|message)|group-(?:turn|task)|ui-operation)-/u.test(content.operationId ?? "")) fail("WATCH_SETUP_QUOTE");
    if (!textMode) return { id, seq: event.seq };
    const full = content.contextRef ? this.transcripts.contextEvent(target.profileId, target.sessionId, event).content : content;
    if (typeof full.text !== "string") fail("WATCH_SETUP_QUOTE");
    return { id, seq: event.seq, text: authoredText(full.text, textMode === "conversation") };
  }

  current(target, rawQuote) {
    const message = this.message(target, target.messageId);
    const quote = authoredText(rawQuote);
    if (!quote || !message.text.includes(quote)) fail("WATCH_SETUP_QUOTE");
    return { message, quote };
  }

  latestUser(target, before = Infinity) {
    if (target.kind === "group") return this.groups.store.latestUserMessage(target.groupId, Math.min(Number.MAX_SAFE_INTEGER, before - 1));
    return this.transcripts.eventsView(target.profileId, target.sessionId).findLast(event => event.seq < before && event.kind === "user");
  }

  assertLatest(target) {
    if (this.latestUser(target)?.id !== target.messageId) fail("WATCH_SETUP_STALE");
  }

  previousSources(target, current, excerpts) {
    if (target.kind !== "chat") fail("WATCH_SETUP_QUOTE");
    const session = this.sessions.getSession(target.sessionKey);
    let before = current.seq;
    return excerpts.toReversed().map(raw => {
      const event = this.latestUser(target, before);
      const run = event?.runId && this.products.getWorkRun(event.runId);
      if (run?.source !== "chat" || run.profileId !== target.profileId || run.sourceId !== target.sessionKey
        || run.workspace !== session.workspace || !event.content.operationId
        || event.id !== transcriptEventId(event.content.transcriptType === "steer" ? "chat-steer-user" : "chat-user", event.content.operationId)) fail("WATCH_SETUP_QUOTE");
      before = event.seq;
      const message = this.message(target, event.id);
      const quote = authoredText(raw);
      return { ref: sourceRef(message, quote), quote };
    }).reverse();
  }

  read(target, id) {
    const setup = this.store.getSetup(target, id);
    if (!setup || setup.state === "canceled") fail("WATCH_SETUP_STALE");
    const quotes = setup.refs.map(ref => {
      const { text } = this.message(target, ref.id);
      const quote = text.slice(ref.start, ref.end);
      if (!quote || digest(quote) !== ref.hash) fail("WATCH_SETUP_STALE");
      return quote;
    });
    return { setup, quotes };
  }

  list(target) {
    return this.store.pendingSetups(target).flatMap(row => {
      try {
        const { quotes } = this.read(target, row.id);
        const excerpt = text => Array.from(text).slice(0, 96).join("");
        return [{ setupId: row.id, state: "pending", request: excerpt(quotes[0]),
          ...(quotes.length > 1 && { latest: excerpt(quotes.at(-1)) }), sourceKind: row.source?.kind ?? row.proposal?.source.kind ?? null,
          needsConfirmation: Boolean(row.awaitingReplyTo) }];
      } catch (error) {
        if (["WATCH_SETUP_QUOTE", "WATCH_SETUP_STALE"].includes(error.code)) return [];
        throw error;
      }
    });
  }

  detail(target, id) {
    const { setup, quotes } = this.read(target, id);
    if (setup.state !== "pending") fail("WATCH_SETUP_STALE");
    return { setupId: id, state: setup.state, request: quotes[0], latest: quotes.at(-1), source: setup.source,
      reviewInstruction: setup.reviewInstruction, needsConfirmation: Boolean(setup.awaitingReplyTo),
      ...(setup.proposal && { definition: setup.proposal }) };
  }

  // A retry of the same status reply after an interrupted run is still a
  // continuation. A different intervening user message must be reconciled.
  assertContinuation(target, setup, message) {
    this.assertLatest(target);
    const previous = this.message(target, setup.refs.at(-1).id);
    if (previous.seq > message.seq) fail("WATCH_SETUP_STALE");
    let before = message.seq;
    while (before > previous.seq) {
      const intervening = this.latestUser(target, before);
      if (!intervening || intervening.seq <= previous.seq) break;
      if (this.message(target, intervening.id).text !== message.text) fail("WATCH_SETUP_STALE");
      before = intervening.seq;
    }
  }

  prepare(target, args, { message, quote }, runId) {
    this.assertLatest(target);
    if (args.connectToolkit && (target.kind !== "chat" || !runId)) fail("WATCH_ACCESS_DENIED");
    const id = args.setupId ?? "setup-" + digest([destinationKey(target), message.id, quote]);
    const prior = this.store.getSetup(target, id);
    const cancel = args.cancel || replyDecision(message.text) === "cancel";
    if (args.setupId && !prior || prior && prior.state !== "pending") {
      if (cancel && prior?.state === "canceled") return { setupId: id, state: "canceled" };
      fail("WATCH_SETUP_STALE");
    }
    if (cancel) {
      if (!prior) fail("WATCH_CANCELED");
      this.store.saveSetup(target, { ...prior, state: "canceled" });
      return { setupId: id, state: "canceled" };
    }
    let awaitingReplyTo = prior?.awaitingReplyTo ?? null;
    if (prior) {
      this.read(target, id);
      if (this.message(target, prior.refs.at(-1).id).seq > message.seq) fail("WATCH_SETUP_STALE");
      // A missed clarification can be reconciled as a proposal, then accepted
      // with one reply. It cannot be silently applied in the same turn.
      try { this.assertContinuation(target, prior, message); }
      catch (error) {
        if (error.code !== "WATCH_SETUP_STALE") throw error;
        awaitingReplyTo = message.id;
      }
    }
    const history = args.earlierUserQuotes ? this.previousSources(target, message, args.earlierUserQuotes) : [];
    if (history.length) awaitingReplyTo = message.id;
    const ref = sourceRef(message, quote);
    const refs = [...(prior?.refs ?? history.map(item => item.ref))];
    if (!refs.some(item => item.id === ref.id && item.hash === ref.hash)) refs.push(ref);
    if (refs.length > 32) fail("WATCH_CAPACITY");
    const criteria = args.reviewInstruction ?? args.definition?.reviewInstruction ?? prior?.reviewInstruction ?? null;
    if (!supportsCriteria(criteria, [prior?.reviewInstruction ?? "", ...history.map(item => item.quote), quote])) fail("WATCH_SETUP_CRITERIA");
    // Explicit edits replace the stored source fields they name; later setup
    // replies can supply previously unknown identities without losing the slug.
    const source = args.source ? { ...(args.source.kind === prior?.source?.kind ? prior.source : {}), ...args.source } : prior?.source ?? null;
    if (args.source && Object.entries(args.source).some(([key, value]) => prior?.source?.[key] && prior.source[key] !== value)) awaitingReplyTo = message.id;
    let proposal = args.definition ?? prior?.proposal ?? null;
    if (proposal) {
      const sourceMatches = Object.entries(source ?? {}).every(([key, value]) => value === proposal.source[key]);
      if (args.definition) {
        if (!sourceMatches) fail("WATCH_SETUP_STALE");
        if (proposal.reviewInstruction && proposal.reviewInstruction !== criteria) fail("WATCH_SETUP_CRITERIA");
        if (criteria) proposal = { ...proposal, reviewInstruction: criteria };
        if (prior?.awaitingReplyTo && digest(prior.proposal) !== digest(proposal)) awaitingReplyTo = message.id;
      } else if (!sourceMatches || criteria !== prior.reviewInstruction) {
        // An explicit amendment invalidates the old machine filters as well as its review text.
        proposal = null;
        if (awaitingReplyTo) awaitingReplyTo = message.id;
      }
    }
    const setup = { id, state: "pending", refs, source, reviewInstruction: criteria, awaitingReplyTo, proposal };
    if (args.connectToolkit) setup.composioConnect = {
      toolkit: args.connectToolkit, runId, messageId: message.id,
    };
    this.store.saveSetup(target, setup);
    const needsConfirmation = Boolean(awaitingReplyTo && (awaitingReplyTo === message.id || replyDecision(message.text) !== "confirm"));
    return { setupId: id, state: "pending", source, reviewInstruction: criteria, needsConfirmation,
      ...(awaitingReplyTo && !proposal && { needsDefinition: true }),
      ...(setup.composioConnect && { connectionCard: { provider: "composio", toolkit: args.connectToolkit } }),
      ...(proposal && { definition: proposal }) };
  }
}

module.exports = { WatchSetupRequests, supportsCriteria, replyDecision };
