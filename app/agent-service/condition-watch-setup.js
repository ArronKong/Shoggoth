"use strict";

const { randomUUID } = require("node:crypto");
const { digest, fail, validWatchQuote } = require("./condition-watch-protocol");
const { truncateUtf8 } = require("./context-compiler");
const { destinationKey } = require("./condition-watch-store");
const { groupProof } = require("./follow-up-group");
const { isUiActionSubmission } = require("./ui-input-provenance");
const { transcriptEventId } = require("./transcript-store");
const {
  normalizeInteractiveRequestV1,
  validInteractiveApprovalOptions,
} = require("../core/shoggoth-interaction-contract");

// Desktop replies prefix quoted messages with Markdown blockquote markers.
// Only the author's own prose can supply watch requirements.
function authoredText(text, includeCode = false) {
  const lines = [];
  let fence = "";
  for (const line of text.split(/\r\n?|\n/u)) {
    if (/^\s*>/u.test(line)) {
      lines.push("");
      continue;
    }
    if (includeCode) {
      lines.push(line);
      continue;
    }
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
  return (
    !criteria ||
    criteria.split(/\r?\n/u).every((line) => quotes.some((quote) => quote.includes(line.trim())))
  );
}

function sourceRef(message, quote) {
  const start = message.text.indexOf(quote);
  if (start < 0 || !quote) fail("WATCH_SETUP_QUOTE");
  return { id: message.id, start, end: start + quote.length, hash: digest(quote) };
}

function setupIdFor(target, message, quote) {
  return "setup-" + digest([destinationKey(target), message.id, quote]);
}

function groupSetupProof(host, target, setup) {
  if (
    target.kind !== "group" ||
    !(setup.followUp?.kind === "sequence" || setup.proposal?.source.compareHistory)
  )
    return undefined;
  // The current turn may already be the confirmation. Recheck the original
  // user rows in full, including any text outside the quoted fragments.
  const [messageId, ...sourceMessageIds] = setup.refs.map((ref) => ref.id);
  return groupProof(host, { ...target, messageId, sourceMessageIds });
}

function replyDecision(text) {
  const reply = text
    .trim()
    .replace(/[。.!！\s]+$/gu, "")
    .toLowerCase();
  if (
    /^(?:算了[，, ]*)?(?:先|暂时)?(?:算了|取消(?:这个)?(?:监控|守望|帮你盯|任务)?|(?:别|不要|不用)(?:再)?(?:建|创建|开启|启用|监控)?(?:它|这个监控)?了?|(?:暂不|不)(?:配置|创建|启用|确认)|拒绝|停下)$/u.test(
      reply,
    ) ||
    /^(?:cancel|decline|deny|stop|no|not now|do not (?:create|enable) it|don't (?:create|enable) it)$/u.test(
      reply,
    )
  )
    return "cancel";
  if (
    /^(?:好(?:的)?|是(?:的)?|可以|行|确认|同意|启用|继续|按(?:这个|刚才|上述)(?:方案|条件)?(?:来|启用|创建)|(?:可以|确认|同意)[，, ]*(?:启用|创建|继续)(?:吧)?|yes|ok(?:ay)?|confirm|enable(?: it)?|go ahead|proceed)$/u.test(
      reply,
    )
  )
    return "confirm";
  return null;
}

// Automatic transfer of files has a wider scope than a notification.
// Use the full authored message, never a selected substring or quoted mail.
// Ambiguous wording can use the normal confirmable proposal in any language.
function confirmFiles(definition, messages) {
  if (!definition?.delivery?.attachments) return false;
  const relevant = messages.filter((text) =>
    /附件|附档|随信文件|附[带上]的文件|attach(?:ed|ments?)?\b/iu.test(text),
  );
  const request = relevant.at(-1);
  if (
    !request ||
    /(?:不[用要需必想]|勿|别|无需|禁止|除了|仅看|只看|do not|don't|never|without|except|skip|no\b)[^。！？.!?\n]{0,24}(?:附件|附档|文件|attach)|(?:附件|附档|文件|attach\w*)[^。！？.!?\n]{0,12}(?:不[要用必需]|别|无需|除外|不用管)/iu.test(
      request,
    )
  )
    return true;
  // A filter ("messages with attachments") is not a request to transfer
  // those files. Only skip confirmation for a direct verb/object link.
  if (
    /[?？]|(?:只|仅)(?:发|给|要|告诉|转|通知|报|提醒|显示)(?:给我|我)?(?:邮件)?(?:标题|主题|发件人|通知|摘要)|\bonly (?:the )?(?:subject|title|sender|summary)\b/iu.test(
      request,
    )
  )
    return true;
  return !/(?:附件|附档|随信文件|附[带上]的文件)(?:也|都|一并|一起|全部|直接|顺便|请|再|给我|\s)*(?:[发传](?:给我|过来|来|到|我)|带上|转给我|下载|取回|保存)|(?:带上|附上|下载|保存|取回|转发|发给我|发来|给我)(?:全部|所有|邮件|原文和|正文和|\s)*(?:附件|附档|随信文件)|\b(?:send|bring|forward|include|download|save|deliver|share)\s+(?:(?:me|the|all|any|its|their|email|original|body|and)\s+)*(?:attachments?|attached files?)\b/iu.test(
    request,
  );
}

class WatchSetupRequests {
  constructor({ store, transcripts, groups, products, sessions }) {
    Object.assign(this, { store, transcripts, groups, products, sessions });
  }

  message(target, id, textMode = "quote") {
    if (target.kind === "group") {
      const message = this.groups.store.getMessage(id);
      if (
        message?.groupId !== target.groupId ||
        message.author.kind !== "user" ||
        message.contextExcluded ||
        message.originKey.startsWith("user:agent-request:")
      )
        fail("WATCH_SETUP_QUOTE");
      return {
        id,
        seq: message.seq,
        ...(textMode && { text: authoredText(message.body, textMode === "conversation") }),
      };
    }
    const event = this.transcripts.getEvent(target.profileId, target.sessionId, id);
    const content = event?.content;
    if (
      event?.kind !== "user" ||
      event.contextExcluded ||
      content.redacted ||
      content.inputOrigin === "system" ||
      content.cronOutputVersion !== undefined ||
      content.borrowedMemoryDerived ||
      isUiActionSubmission(event) ||
      (content.transcriptType && content.transcriptType !== "steer") ||
      /^(?:federation-(?:send|message)|group-(?:turn|task)|ui-operation)-/u.test(
        content.operationId ?? "",
      )
    )
      fail("WATCH_SETUP_QUOTE");
    if (!textMode) return { id, seq: event.seq };
    const full = content.contextRef
      ? this.transcripts.contextEvent(target.profileId, target.sessionId, event).content
      : content;
    if (typeof full.text !== "string") fail("WATCH_SETUP_QUOTE");
    return { id, seq: event.seq, text: authoredText(full.text, textMode === "conversation") };
  }

  current(target, rawQuote, setupId) {
    let choice = null,
      choiceSetup;
    if (target.kind === "chat") {
      const turn = this.#chatTurn(target);
      if (turn.event?.id !== target.messageId) fail("WATCH_SETUP_STALE");
      choice = turn.choice ?? turn.declined;
      const fieldId = choice?.answers.length === 1 && choice.answers[0].fieldId;
      if (fieldId && fieldId.startsWith("watch_confirm_")) {
        choiceSetup = this.store.setupForConfirmation(target, fieldId);
        if (!choiceSetup || (setupId && setupId !== choiceSetup.id)) fail("WATCH_SETUP_STALE");
      }
      if (turn.declined) {
        if (!choiceSetup) fail("WATCH_SETUP_QUOTE");
        if (choiceSetup.state === "created") fail("WATCH_SETUP_STALE");
        return { declinedSetup: choiceSetup };
      }
    }
    const message = this.message(target, target.messageId);
    let quote = authoredText(rawQuote);
    const selected = choice?.answers.some(
      (answer) => answer.label === rawQuote || answer.value === rawQuote,
    );
    let saved = choiceSetup ?? (setupId && this.store.getSetup(target, setupId));
    if (choice && !setupId && !saved) {
      if (!selected) saved = this.store.getSetup(target, setupIdFor(target, message, quote));
      if (!saved && (selected || quote === message.text)) {
        // Preparation may have used a shorter excerpt of this same message.
        const candidates = this.store.setupsForMessage(target, message.id);
        if (candidates.length > 1) fail("WATCH_SETUP_AMBIGUOUS");
        saved = candidates[0];
      }
    }
    if (selected) {
      // A verified selection identifies the request. Only the author's words
      // can become a saved excerpt or support a review instruction.
      const ref = saved?.refs.findLast((item) => item.id === message.id);
      if (validWatchQuote(message.text)) quote = message.text;
      else if (ref) {
        quote = message.text.slice(ref.start, ref.end);
        if (digest(quote) !== ref.hash) fail("WATCH_SETUP_STALE");
      } else quote = truncateUtf8(message.text, 2048).content;
    }
    if (!validWatchQuote(quote) || !message.text.includes(quote)) fail("WATCH_SETUP_QUOTE");
    return {
      message,
      quote,
      requirements: selected ? message.text : quote,
      choice,
      setupId: saved?.id ?? setupId,
    };
  }

  latestUser(target, before = Infinity) {
    if (target.kind === "group")
      return this.groups.store.latestUserMessage(
        target.groupId,
        Math.min(Number.MAX_SAFE_INTEGER, before - 1),
      );
    return this.#chatTurn(target, before).event;
  }

  #chatTurn(target, before = Infinity) {
    const events = this.transcripts.eventsView(target.profileId, target.sessionId);
    let latest,
      choice = null;
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event.seq >= before || event.kind !== "user") continue;
      if (latest && event.runId !== latest.runId) break;
      latest ??= event;
      if (event.content.transcriptType !== "interaction.response") {
        return { event, choice: choice && choice.promptSeq > event.seq ? choice : null };
      }
      const response = this.#interaction(target, event);
      if (!response) return { event, choice: null };
      if (response.declined) return { event, choice: null, declined: response };
      if (response.answers) choice ??= response;
    }
    return { event: latest, choice: null };
  }

  #interaction(target, event) {
    if (!event.runId || event.content.redacted) return false;
    let prompt;
    try {
      if (event.content.displayRef)
        event = this.transcripts.displayEvent(target.profileId, target.sessionId, event);
      const { requestId } = event.content;
      if (
        typeof requestId !== "string" ||
        event.id !== transcriptEventId("interactive-response", requestId)
      )
        return false;
      prompt = this.transcripts.getEvent(
        target.profileId,
        target.sessionId,
        transcriptEventId("chat-request", requestId),
      );
      if (
        !prompt ||
        prompt.runId !== event.runId ||
        prompt.sessionId !== event.sessionId ||
        prompt.seq >= event.seq ||
        prompt.contextExcluded ||
        prompt.content.redacted
      )
        return false;
      if (prompt.content.displayRef)
        prompt = this.transcripts.displayEvent(target.profileId, target.sessionId, prompt);
      if (
        prompt.content.requestId !== requestId ||
        prompt.content.redacted ||
        event.content.redacted
      )
        return false;
    } catch {
      return false;
    }
    const { text } = event.content;
    if (prompt.kind === "approval" && prompt.content.transcriptType === "approval") {
      if (
        prompt.content.approvalOptions !== undefined &&
        !validInteractiveApprovalOptions(prompt.content.approvalOptions)
      )
        return false;
      const options = prompt.content.approvalOptions;
      if (!options)
        return (
          text === "授权：仅本次允许" ||
          (prompt.content.sessionApprovalAvailable === true && text === "授权：允许本次会话")
        );
      if (text === "授权：拒绝" || text === "授权：取消") return false;
      const selected = options.filter((option) => text === `授权：${option.label}`);
      return selected.length === 1 && ["allow_once", "allow_always"].includes(selected[0].kind);
    }
    if (
      prompt.kind !== "input" ||
      prompt.content.transcriptType !== "prompt" ||
      event.contextExcluded ||
      !text?.startsWith("补充：")
    )
      return false;
    let fields;
    try {
      ({ fields } = normalizeInteractiveRequestV1({
        runId: event.runId,
        eventType: "prompt",
        payload: prompt.content,
      }));
    } catch {
      return false;
    }
    const remaining = new Map(fields.map((field) => [field.id, field]));
    const answers = [];
    let submitted = text.slice("补充：".length);
    while (submitted) {
      const split = submitted.indexOf(": ");
      const field = remaining.get(submitted.slice(0, split));
      if (split < 0 || !field || field.secret) return false;
      const rest = submitted.slice(split + 2);
      const matches = field.options.filter(
        (option) => rest === option.value || rest.startsWith(option.value + "\n"),
      );
      if (matches.length !== 1) return false;
      const { label, value } = matches[0];
      answers.push({ fieldId: field.id, label, value });
      remaining.delete(field.id);
      submitted = rest.slice(value.length + 1);
    }
    if (
      !answers.length ||
      [...remaining.values()].some((field) => field.required) ||
      (event.content.displayText !== undefined &&
        event.content.displayText !== answers.map((answer) => answer.label).join("\n"))
    )
      return false;
    if (fields.some((field) => field.id === "confirm_product_action")) {
      // The MCP helper uses this reserved field for an operation's permission.
      // Its approval must preserve the preceding setup choice.
      return (
        answers.length === 1 &&
        answers[0].fieldId === "confirm_product_action" &&
        answers[0].value === "确认执行"
      );
    }
    const declined = answers.some(
      (answer) =>
        replyDecision(answer.label) === "cancel" || replyDecision(answer.value) === "cancel",
    );
    return { id: event.id, promptSeq: prompt.seq, answers, declined };
  }

  assertLatest(target, expectedChoiceId) {
    const turn =
      target.kind === "chat" ? this.#chatTurn(target) : { event: this.latestUser(target) };
    if (
      turn.event?.id !== target.messageId ||
      (expectedChoiceId !== undefined && expectedChoiceId !== (turn.choice?.id ?? null))
    )
      fail("WATCH_SETUP_STALE");
  }

  confirmed(setup, { message, choice }) {
    if (!setup.awaitingReplyTo) return true;
    if (!setup.proposal) return false;
    const selected = choice?.answers.length === 1 ? choice.answers[0] : null;
    if (
      selected &&
      selected.fieldId === setup.confirmationQuestionId &&
      replyDecision(selected.label) === "confirm"
    )
      return true;
    return setup.awaitingReplyTo !== message.id && replyDecision(message.text) === "confirm";
  }

  previousSources(target, current, excerpts) {
    if (target.kind !== "chat") fail("WATCH_SETUP_QUOTE");
    const session = this.sessions.getSession(target.sessionKey);
    let before = current.seq;
    return excerpts
      .toReversed()
      .map((raw) => {
        const event = this.latestUser(target, before);
        const run = event?.runId && this.products.getWorkRun(event.runId);
        if (
          run?.source !== "chat" ||
          run.profileId !== target.profileId ||
          run.sourceId !== target.sessionKey ||
          run.workspace !== session.workspace ||
          !event.content.operationId ||
          event.id !==
            transcriptEventId(
              event.content.transcriptType === "steer" ? "chat-steer-user" : "chat-user",
              event.content.operationId,
            )
        )
          fail("WATCH_SETUP_QUOTE");
        before = event.seq;
        const message = this.message(target, event.id);
        const quote = authoredText(raw);
        return { ref: sourceRef(message, quote), quote };
      })
      .reverse();
  }

  read(target, id) {
    const setup = this.store.getSetup(target, id);
    if (!setup || setup.state === "canceled") fail("WATCH_SETUP_STALE");
    if (setup.groupProof !== groupSetupProof(this, target, setup)) fail("WATCH_SETUP_STALE");
    const quotes = setup.refs.map((ref) => {
      const { text } = this.message(target, ref.id);
      const quote = text.slice(ref.start, ref.end);
      if (!quote || digest(quote) !== ref.hash) fail("WATCH_SETUP_STALE");
      return quote;
    });
    return { setup, quotes };
  }

  list(target) {
    return this.store.pendingSetups(target).flatMap((row) => {
      try {
        const { quotes } = this.read(target, row.id);
        const excerpt = (text) => Array.from(text).slice(0, 96).join("");
        return [
          {
            setupId: row.id,
            state: "pending",
            request: excerpt(quotes[0]),
            ...(quotes.length > 1 && { latest: excerpt(quotes.at(-1)) }),
            sourceKind: row.source?.kind ?? row.proposal?.source.kind ?? null,
            ...(row.amendment && { watchId: row.amendment.watchId }),
            needsConfirmation: Boolean(row.awaitingReplyTo),
          },
        ];
      } catch (error) {
        if (["WATCH_SETUP_QUOTE", "WATCH_SETUP_STALE"].includes(error.code)) return [];
        throw error;
      }
    });
  }

  detail(target, id) {
    const { setup, quotes } = this.read(target, id);
    if (setup.state !== "pending") fail("WATCH_SETUP_STALE");
    return {
      setupId: id,
      state: setup.state,
      request: quotes[0],
      latest: quotes.at(-1),
      source: setup.source,
      reviewInstruction: setup.reviewInstruction,
      needsConfirmation: Boolean(setup.awaitingReplyTo),
      ...(setup.amendment && setup.amendment),
      ...(setup.followUp
        ? { sourceRef: setup.sourceRef, preview: setup.preview }
        : setup.proposal && { definition: setup.proposal }),
      ...(setup.confirmationQuestionId && { confirmationQuestionId: setup.confirmationQuestionId }),
    };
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

  prepareAmendment(target, args, { message, quote }, amendment, proposal) {
    this.assertLatest(target);
    if (replyDecision(message.text)) fail("WATCH_SETUP_QUOTE");
    const id = args.setupId ?? setupIdFor(target, message, quote);
    const prior = this.store.getSetup(target, id);
    if (prior || args.setupId) {
      if (prior?.state !== "pending" || prior.amendment?.watchId !== amendment.watchId)
        fail("WATCH_SETUP_STALE");
      this.read(target, id);
    }
    const same =
      prior &&
      prior.awaitingReplyTo === message.id &&
      digest(prior.proposal) === digest(proposal) &&
      digest(prior.amendment) === digest(amendment);
    const setup = {
      id,
      state: "pending",
      refs: [sourceRef(message, quote)],
      amendment,
      proposal,
      awaitingReplyTo: message.id,
      confirmationQuestionId: same ? prior.confirmationQuestionId : "watch_confirm_" + randomUUID(),
    };
    this.store.saveSetup(target, setup);
    return this.detail(target, id);
  }

  prepare(target, args, { message, quote, requirements = quote, choice }, runId, followUp = null) {
    this.assertLatest(target);
    if (args.connectToolkit && (target.kind !== "chat" || !runId)) fail("WATCH_ACCESS_DENIED");
    const id = args.setupId ?? setupIdFor(target, message, quote);
    const prior = this.store.getSetup(target, id);
    const cancel = args.cancel || replyDecision(message.text) === "cancel";
    if ((args.setupId && !prior) || (prior && prior.state !== "pending")) {
      if (cancel && prior?.state === "canceled") return { setupId: id, state: "canceled" };
      fail("WATCH_SETUP_STALE");
    }
    if (cancel) {
      if (!prior) fail("WATCH_CANCELED");
      this.store.saveSetup(target, { ...prior, state: "canceled" });
      return { setupId: id, state: "canceled" };
    }
    if (prior?.amendment || (prior?.followUp && !followUp)) fail("WATCH_SETUP_STALE");
    let awaitingReplyTo = prior?.awaitingReplyTo ?? null;
    if (prior) {
      this.read(target, id);
      if (this.message(target, prior.refs.at(-1).id).seq > message.seq) fail("WATCH_SETUP_STALE");
      // A missed clarification can be reconciled as a proposal, then accepted
      // with one reply. It cannot be silently applied in the same turn.
      try {
        this.assertContinuation(target, prior, message);
      } catch (error) {
        if (error.code !== "WATCH_SETUP_STALE") throw error;
        awaitingReplyTo = message.id;
      }
    }
    const history = args.earlierUserQuotes
      ? this.previousSources(target, message, args.earlierUserQuotes)
      : [];
    if (history.length) awaitingReplyTo = message.id;
    const ref = sourceRef(message, quote);
    const refs = [...(prior?.refs ?? history.map((item) => item.ref))];
    if (!refs.some((item) => item.id === ref.id && item.hash === ref.hash)) refs.push(ref);
    if (refs.length > 32) fail("WATCH_CAPACITY");
    const criteria =
      args.reviewInstruction ??
      args.definition?.reviewInstruction ??
      prior?.reviewInstruction ??
      null;
    if (
      !supportsCriteria(criteria, [
        prior?.reviewInstruction ?? "",
        ...history.map((item) => item.quote),
        requirements,
      ])
    )
      fail("WATCH_SETUP_CRITERIA");
    // Explicit edits replace the stored source fields they name; later setup
    // replies can supply previously unknown identities without losing the slug.
    const source = args.source
      ? { ...(args.source.kind === prior?.source?.kind ? prior.source : {}), ...args.source }
      : (prior?.source ?? null);
    if (
      args.source &&
      Object.entries(args.source).some(
        ([key, value]) => prior?.source?.[key] && prior.source[key] !== value,
      )
    )
      awaitingReplyTo = message.id;
    let proposal = args.definition ?? prior?.proposal ?? null;
    if (proposal) {
      const sourceMatches = Object.entries(source ?? {}).every(
        ([key, value]) => value === proposal.source[key],
      );
      if (args.definition) {
        if (!sourceMatches) fail("WATCH_SETUP_STALE");
        if (proposal.reviewInstruction && proposal.reviewInstruction !== criteria)
          fail("WATCH_SETUP_CRITERIA");
        if (criteria) proposal = { ...proposal, reviewInstruction: criteria };
        if (prior?.awaitingReplyTo && digest(prior.proposal) !== digest(proposal))
          awaitingReplyTo = message.id;
      } else if (!sourceMatches || criteria !== prior.reviewInstruction) {
        // An explicit amendment invalidates the old machine filters as well as its review text.
        proposal = null;
        if (awaitingReplyTo) awaitingReplyTo = message.id;
      }
    }
    if (
      followUp ||
      args.definition?.source.comparePath ||
      args.definition?.diagnosticLog ||
      confirmFiles(
        args.definition,
        refs.map((item) => this.message(target, item.id).text),
      )
    )
      awaitingReplyTo = message.id;
    const setup = {
      id,
      state: "pending",
      refs,
      source,
      reviewInstruction: criteria,
      awaitingReplyTo,
      proposal,
      ...followUp,
    };
    const proof = groupSetupProof(this, target, setup);
    if (proof) setup.groupProof = proof;
    if (target.kind === "chat" && awaitingReplyTo && proposal) {
      const sameProposal =
        prior?.confirmationQuestionId &&
        prior.awaitingReplyTo === awaitingReplyTo &&
        prior.sourceRef === setup.sourceRef &&
        digest(prior.proposal) === digest(proposal);
      setup.confirmationQuestionId = sameProposal
        ? prior.confirmationQuestionId
        : "watch_confirm_" + randomUUID();
    }
    const connection = prior?.composioConnect;
    if (
      connection &&
      connection.runId === runId &&
      connection.messageId === message.id &&
      (!args.connectToolkit || args.connectToolkit === connection.toolkit) &&
      digest(prior.source) === digest(source)
    ) {
      setup.composioConnect = connection;
    } else if (args.connectToolkit) {
      setup.composioConnect = { toolkit: args.connectToolkit, runId, messageId: message.id };
    }
    this.store.saveSetup(target, setup);
    if (followUp)
      return {
        setupId: id,
        state: "pending",
        sourceRef: setup.sourceRef,
        preview: setup.preview,
        confirmationQuestionId: setup.confirmationQuestionId,
        needsConfirmation: true,
      };
    const needsConfirmation = !this.confirmed(setup, { message, choice });
    return {
      setupId: id,
      state: "pending",
      source,
      reviewInstruction: criteria,
      needsConfirmation,
      ...(needsConfirmation &&
        setup.confirmationQuestionId && { confirmationQuestionId: setup.confirmationQuestionId }),
      ...(awaitingReplyTo && !proposal && { needsDefinition: true }),
      ...(setup.composioConnect &&
        !setup.composioConnect.continued && {
          connectionCard: {
            provider: setup.composioConnect.toolkit === "agently-mail" ? "connector" : "composio",
            toolkit: setup.composioConnect.toolkit,
          },
        }),
      ...(proposal && { definition: proposal }),
    };
  }
}

module.exports = { confirmFiles, WatchSetupRequests, supportsCriteria, replyDecision };
