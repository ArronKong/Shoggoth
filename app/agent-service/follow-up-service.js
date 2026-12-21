"use strict";

const { randomBytes, randomUUID } = require("node:crypto");
const { normalizeDefinition, digest, fail } = require("./condition-watch-protocol");
const { destinationKey } = require("./condition-watch-store");
const { replyDecision } = require("./condition-watch-setup");
const { transcriptEventId } = require("./transcript-store");
const { serviceError } = require("./security");
const { FollowUpGmail } = require("./follow-up-gmail");
const { FollowUpNativeGmail } = require("./follow-up-native-gmail");
const { nativeSource, NATIVE_SLUG } = require("./follow-up-events");
const plan = require("./follow-up-sequence");
const { FollowUpSequences } = require("./follow-up-sequence-service");
const { retryableDraft } = require("./tracking-execution");
const { FollowUpRunner } = require("./follow-up-runner");
const { FollowUpDelivery } = require("./follow-up-delivery");
const { sealDraft, readDraft } = require("./follow-up-model");
const { DESKTOP, GRANTS, TERMINAL, validateParams, offerId } = require("./follow-up-protocol");
const { summarizePriceHistory } = require("./condition-watch-offer-history");
const { isInvestigation, LIMITS } = require("./follow-up-investigation");

const { taskGroup, compareTasks, taskActions, canResumeWatch } = require("./tracking-tasks");
const PAGE_TTL_MS = 60_000;
const MAX_PAGES = 64;
const MAX_PAGE_IDS = 32_768;

const SLUG = "GMAIL_NEW_GMAIL_MESSAGE";
const ordinaryWatch = (source) =>
  !isInvestigation(source) && !(source.kind === "product_offer" && source.compareHistory);
const revisionConflict = () => {
  throw serviceError("REVISION_CONFLICT", "跟进状态已变化，请刷新");
};
const sameBinding = (left, right) =>
  !!left &&
  !!right &&
  left.scope === right.scope &&
  left.accountId === right.accountId &&
  left.userId === right.userId;

class FollowUpService {
  constructor({
    host,
    stage,
    gmail,
    sender,
    draftCrypto,
    validate,
    validateWatch,
    publish,
    privateSession = () => false,
  }) {
    Object.assign(this, {
      host,
      stage,
      draftCrypto,
      validate,
      validateWatch,
      publish,
      privateSession,
    });
    this.store = host.store.followUps;
    this.acceptance = sender?.acceptance;
    this.canDraft = stage === "B" || (stage === "C" && !!sender);
    this.enabled =
      !!this.store && (this.canDraft || (stage === "A" && !!(host.composio || host.connectors)));
    this.gmail =
      gmail ??
      new FollowUpGmail({
        composio: host.composio,
        now: host.now,
        supplementMetadata: !this.acceptance && (stage === "A" || stage === "B"),
        evidenceReader: this.acceptance ? sender.evidenceReader : undefined,
      });
    this.nativeGmail = new FollowUpNativeGmail({ connector: host.connectors, now: host.now });
    this.sequences = new FollowUpSequences(this);
    this.runner = new FollowUpRunner(this);
    this.delivery = new FollowUpDelivery(this, sender);
  }

  nextWake() {
    return this.enabled ? this.runner.nextWake() : null;
  }
  resume() {
    if (this.enabled) {
      this.delivery.resume();
      this.runner.resume();
    }
  }
  refresh() {
    if (this.enabled) this.runner.refresh();
  }
  accept(event, kind = "composio_trigger") {
    if (this.enabled && (event.slug === SLUG || event.slug === NATIVE_SLUG))
      this.runner.accept(event, kind);
  }

  #provider(definition) {
    const { source } = definition;
    if (nativeSource(source)) return this.nativeGmail;
    if (source.kind === "composio_trigger" && source.slug === SLUG && this.host.composio)
      return this.host.composio;
    fail("WATCH_SOURCE_DENIED");
  }

  reader(row) {
    return nativeSource(row.definition.source) ? this.nativeGmail : this.gmail;
  }

  authorized(row) {
    try {
      if (
        row.followUp &&
        (nativeSource(row.definition.source) !== (row.followUp.source === "native_gmail") ||
          row.definition.source.account !== row.followUp.account ||
          (nativeSource(row.definition.source) && row.followUp.ifNoReply === "draft_for_approval"))
      )
        return false;
      return this.#provider(row.definition).authorized(row);
    } catch {
      return false;
    }
  }

  async verifyMailbox(row, signal) {
    if (!nativeSource(row.definition.source))
      return this.host.composio.verifyGmailAccess({ ...row, mailSync: row.source }, signal);
    const { verify } = await this.nativeGmail.access(this.runner.input(row, true), signal);
    verify();
  }
  tick(now) {
    if (this.enabled) this.runner.tick(now);
  }
  abortProfile(profileId) {
    this.delivery.abortProfile(profileId);
    this.runner.abortProfile(profileId);
  }
  close() {
    for (const key of this.#pages.keys()) this.#dropPage(key);
    return Promise.all([this.delivery.close(), this.runner.close()]);
  }

  checkTarget(target, ordinary = false) {
    if (!this.host.running || (!ordinary && !this.host.store.hasFollowUps))
      fail("WATCH_UNAVAILABLE");
    if (
      target.kind !== "chat" ||
      this.host.groups.store.isInternalSessionKey(target.sessionKey) ||
      this.privateSession(target.sessionKey) ||
      this.host.sessions.getCronSessionOrigin?.(target.sessionKey)
    )
      fail("WATCH_ACCESS_DENIED");
    this.validate(target);
  }

  // Prove a confirmation-only turn against both the user transcript and
  // the committed activation. Never infer success from model/tool text.
  confirmedActivation(run, { requireLatest = false } = {}) {
    const prefix = "shoggoth:chat-send:";
    if (!this.store || run?.source !== "chat" || !run.idempotencyKey?.startsWith(prefix))
      return false;
    try {
      const session = this.host.sessions.getSession(run.sourceId);
      if (!session || session.profileId !== run.profileId || session.workspace !== run.workspace)
        return false;
      const operationId = run.idempotencyKey.slice(prefix.length);
      const messageId = transcriptEventId("chat-user", operationId);
      const event = this.host.transcripts.getEvent(run.profileId, session.id, messageId);
      if (
        event?.kind !== "user" ||
        event.runId !== run.id ||
        event.content.operationId !== operationId ||
        event.contextExcluded ||
        event.content.redacted ||
        event.content.attachments?.length ||
        typeof event.content.text !== "string" ||
        replyDecision(event.content.text) !== "confirm"
      )
        return false;
      const row = this.store.activationForMessage(run.profileId, session.id, messageId);
      if (
        !row ||
        row.target.profileId !== run.profileId ||
        row.target.sessionKey !== session.sessionKey ||
        row.state === "canceled" ||
        row.createdAt < run.startedAt ||
        (run.finishedAt != null && row.createdAt > run.finishedAt)
      )
        return false;
      this.checkTarget(row.target);
      return !requireLatest || this.host.setupRequests.latestUser(row.target)?.id === messageId;
    } catch {
      // Missing or withdrawn evidence must not suppress a read or an error.
      return false;
    }
  }

  get pricesEnabled() {
    return !this.acceptance && this.canDraft && this.host.store.hasFollowUps;
  }

  #watchProblem(row) {
    const problem = this.host.store.trackingProblem(row);
    if (!problem?.retryEventId) return problem;
    const { reason, retryEventId } = problem;
    const { profileId, sessionId } = row.target;
    try {
      if (!ordinaryWatch(row.definition.source) && !this.pricesEnabled) return { reason };
      this.validateWatch(row);
      if (
        row.definition.action === "agent_review" &&
        (!this.host.generateReview || !this.host.resolveReview?.(profileId, row.modelSelection))
      )
        return { reason };
      const { watchNoticeEventId } = require("./notice-delivery-controller");
      if (
        row.definition.action === "agent_run" &&
        this.host.store.event(retryEventId)?.state === "published"
      )
        return problem;
      const id = watchNoticeEventId(row.id, "notice-" + retryEventId);
      if (this.host.transcripts.getEvent(profileId, sessionId, id) != null) return { reason };
      return problem;
    } catch {
      return { reason };
    }
  }

  #watchItem(row, agentId, detail = false, cardSession) {
    const { id, revision, target, definition, createdAt, updatedAt, checkpoint } = row;
    const { name, source, predicate } = definition;
    const deadlineAt =
      predicate.at ??
      (predicate.op === "missing_daily" ? (checkpoint?.dueAt ?? null) : definition.deadlineAt);
    const { reason: issue, retryEventId, nextCheckAt } = this.#watchProblem(row) ?? {};
    const state = issue
      ? "needs_attention"
      : {
          enabled: "waiting",
          blocked: "needs_attention",
          finishing: "processing",
          paused: "paused",
          completed: "completed",
        }[row.state];
    if (ordinaryWatch(source)) {
      const gmail =
        (source.kind === "composio_trigger" && source.slug === SLUG) || nativeSource(source);
      return {
        kind: "watch",
        sourceKind: gmail ? "gmail" : source.kind,
        id,
        revision,
        agentId,
        ...(retryEventId && { retryEventId }),
        sessionKey: target.sessionKey,
        name,
        state,
        createdAt,
        updatedAt,
        deadlineAt,
        lastVerifiedAt: row.mailSync?.lastSyncedAt ?? checkpoint?.observedAt ?? null,
        nextCheckAt:
          source.kind === "github_activity"
            ? (nextCheckAt ?? row.nextDueAt)
            : state === "waiting"
              ? (row.mailSync?.retryAt ?? (definition.intervalMs ? row.nextDueAt : null))
              : null,
        reason:
          issue ??
          row.mailSync?.reason ??
          (row.reason === "coverage_gap" ? row.reason : (row.failure?.code ?? row.reason ?? null)),
        ...(detail && {
          intervalMs: definition.intervalMs,
          stopAfterDelivery: definition.stopAfterDelivery,
          canResume: canResumeWatch(row, this.host.now()),
        }),
      };
    }
    const reason =
      issue ||
      (!this.pricesEnabled && state !== "completed"
        ? "FOLLOW_UP_DISABLED"
        : isInvestigation(source)
          ? (row.reason ?? row.failure?.code ?? null)
          : (row.failure?.code ??
            (state === "waiting" && row.reason === "offer_verification_pending"
              ? row.reason
              : state === "waiting" && checkpoint?.priceAnomalous
                ? "offer_anomalous"
                : null)));
    const summary = {
      kind: source.kind,
      id,
      revision,
      agentId,
      sessionKey: target.sessionKey,
      name,
      ...(retryEventId && { retryEventId }),
      state,
      createdAt,
      updatedAt,
      deadlineAt,
      nextCheckAt: row.nextDueAt,
      lastVerifiedAt: checkpoint?.observedAt ?? null,
      reason,
    };
    if (!detail) return summary;
    summary.intervalMs = definition.intervalMs;
    summary.canResume =
      this.pricesEnabled &&
      state === "paused" &&
      !!row.binding &&
      (deadlineAt ?? Infinity) > this.host.now();
    if (isInvestigation(source)) {
      const { wakes = 0, calls = 0, reviews = 0 } = row.budget ?? {};
      const pull = source.kind === "github_pr";
      return {
        ...summary,
        investigation: {
          resource: pull
            ? source.owner +
              "/" +
              source.repo +
              " #" +
              source.number +
              (source.comparePath ? " ↔ " + source.comparePath : "")
            : source.path,
          mode: pull ? "review" : source.mode,
          requiredChecks: source.requiredChecks ?? [],
          version: checkpoint?.baseline?.value ?? null,
          wakes,
          calls,
          reviews,
          maxWakes: LIMITS.wakes,
          maxCalls: LIMITS.calls,
          maxReviews: LIMITS.reviews,
        },
      };
    }
    const {
      sku,
      seller,
      condition,
      currency,
      priceBasis = "regular",
      eligibility = null,
      shippingCountry = null,
    } = source;
    const {
      currency: _,
      shippingCountry: __,
      ...history
    } = summarizePriceHistory(checkpoint, definition, this.host.now(), {
      includePoints: !!cardSession && cardSession === target.sessionKey,
    });
    return {
      ...summary,
      offer: {
        sku,
        seller,
        condition,
        currency,
        priceBasis,
        eligibility,
        shippingCountry,
        op: predicate.op,
        target: predicate.value,
        history,
      },
    };
  }

  checkAccess(row) {
    this.checkTarget(row.target);
    if (!row.binding || !this.authorized(row)) fail("WATCH_SOURCE_DENIED");
  }

  checkPreview(target, setup) {
    if (target.kind === "group") {
      if (
        !plan.isSequence(setup) ||
        !plan.sameConversation(target, { kind: "group", ...setup.followUpOwner })
      )
        fail("WATCH_SETUP_STALE");
      this.validate(target);
      return this.sequences.checkPreview(target, setup);
    }
    if (
      !this.enabled ||
      setup.followUpOwner?.profileId !== target.profileId ||
      setup.followUpOwner.sessionId !== target.sessionId
    )
      fail("WATCH_SETUP_STALE");
    if (plan.isSequence(setup)) return this.sequences.checkPreview(target, setup);
    this.checkAccess({ target, definition: setup.proposal, binding: { scope: setup.scope } });
  }

  #features(rule, target, modelSelection) {
    if (
      this.acceptance &&
      !this.acceptance.matchesRule(
        target.profileId,
        rule,
        this.host.composio?.followUpBinding(target.profileId, rule.account),
      )
    )
      fail("WATCH_SEND_UNAVAILABLE");
    if (
      rule.ifNoReply === "draft_for_approval" &&
      (!this.delivery.enabled ||
        rule.source === "native_gmail" ||
        (this.delivery.sender.permissions &&
          !this.delivery.sender.canApprove({
            profileId: target.profileId,
            account: rule.account,
            binding: this.host.composio.followUpBinding(target.profileId, rule.account),
          })))
    )
      fail("WATCH_SEND_UNAVAILABLE");
    if (rule.ifNoReply !== "remind" || rule.onReply === "analyze") {
      if (
        !this.canDraft ||
        !this.host.generateReview ||
        !this.host.resolveReview?.(target.profileId, modelSelection) ||
        (rule.ifNoReply !== "remind" && !this.draftCrypto)
      )
        fail("WATCH_REVIEW_UNAVAILABLE");
    }
  }

  #get(id, profileId, target) {
    const row = this.store.get(id);
    if (
      !row ||
      row.target.profileId !== profileId ||
      (target ? !plan.sameConversation(row.target, target) : row.target.kind !== "chat")
    )
      fail("WATCH_NOT_FOUND");
    if (plan.isSequence(row)) this.sequences.checkTarget(row);
    else this.checkTarget(row.target);
    return row;
  }

  #item(row, linkPublishedNotice = false, detail = false) {
    const { id, target, revision, state, createdAt, updatedAt, followUp, reason } = row;
    const { name, deadlineAt, timeZone, onReply, ifNoReply } = followUp;
    if (plan.isSequence(row)) {
      return {
        id,
        revision,
        agentId: this.host.products.getAgentProfile(target.profileId).agentId,
        ...(target.kind === "group"
          ? { groupId: target.groupId }
          : { sessionKey: target.sessionKey }),
        name,
        state,
        createdAt,
        updatedAt,
        deadlineAt,
        ...plan.summary(row, detail),
        reason:
          !this.sequences.enabled && !TERMINAL.has(state)
            ? "FOLLOW_UP_DISABLED"
            : row.outbox?.state === "blocked"
              ? "WATCH_DELIVERY_UNAVAILABLE"
              : reason === "FOLLOW_UP_DISABLED"
                ? "paused"
                : reason,
        lastVerifiedAt: row.lastVerifiedAt ?? null,
        nextCheckAt: this.sequences.enabled ? row.nextDueAt : null,
      };
    }
    const link =
      linkPublishedNotice &&
      row.outbox?.state === "published" &&
      ((state === "awaiting_user" && ifNoReply === "draft" && row.outbox.kind === "draft") ||
        (state === "needs_attention" && row.outbox.kind === "attention"));
    return {
      id,
      revision,
      agentId: this.host.products.getAgentProfile(target.profileId).agentId,
      sessionKey: target.sessionKey,
      name,
      state: state === "paused" && reason === "SEND_UNCERTAIN" ? "needs_attention" : state,
      createdAt,
      updatedAt,
      deadlineAt,
      timeZone,
      onReply,
      ifNoReply,
      ...((link || (ifNoReply === "draft_for_approval" && row.outbox)) && {
        noticeId: row.outbox.id,
      }),
      reason: ["SEND_UNCERTAIN", "sent"].includes(reason)
        ? reason
        : !this.enabled || (state === "awaiting_user" && !this.canDraft)
          ? "FOLLOW_UP_DISABLED"
          : row.outbox?.state === "blocked"
            ? "WATCH_DELIVERY_UNAVAILABLE"
            : (reason ?? null),
      lastVerifiedAt: row.lastVerifiedAt ?? null,
      nextCheckAt: this.enabled ? (row.nextDueAt ?? null) : null,
    };
  }

  #canSetModel(row) {
    if (
      !this.host.reviewBindings ||
      !this.host.validateReviewModel ||
      this.acceptance ||
      row.target.kind !== "chat" ||
      TERMINAL.has(row.state) ||
      row.reason === "SEND_UNCERTAIN"
    )
      return false;
    if (!row.followUp)
      return row.state !== "draft" && (ordinaryWatch(row.definition.source) || this.pricesEnabled);
    return (
      (row.sequence ? this.sequences.enabled : this.enabled) &&
      ["waiting", "paused", "needs_attention", "awaiting_user"].includes(row.state)
    );
  }

  async #setModel(row, args, current) {
    const { modelSelection, expectedRevision, operationId } = args;
    const { profileId } = row.target;
    const key = (row.followUp ? "command:" : "watch-panel:") + operationId;
    const store = this.host.store;
    // Preserve the original receipt even if the selected model has since
    // gone offline. A repeated operation with a different payload conflicts.
    const replay = row.followUp ? this.store.replay(key, row.id, args) : store.hasOperation(key);
    if (!replay) {
      if (!this.#canSetModel(row) || expectedRevision !== row.revision) revisionConflict();
      if (modelSelection) {
        try {
          if (!this.host.reviewBindings(profileId).includes(modelSelection.bindingId))
            fail("WATCH_REVIEW_UNAVAILABLE");
          const route = this.host.resolveReview(profileId, modelSelection);
          await this.host.validateReviewModel(profileId, modelSelection);
          if (
            !route?.fingerprint ||
            this.host.resolveReview(profileId, modelSelection)?.fingerprint !== route.fingerprint
          )
            fail("WATCH_REVIEW_UNAVAILABLE");
        } catch {
          fail("WATCH_REVIEW_UNAVAILABLE");
        }
      }
    }
    current();
    if (row.followUp) {
      if (replay) return replay;
      if (this.runner.jobs.has(row.id)) revisionConflict();
      return this.store.setModel(row, modelSelection, key, args);
    }
    store.operation(key, row.id, [args, row.target], () => {
      store.setModel(row, modelSelection);
      return { watchId: row.id };
    });
  }

  // Summaries only contain server-issued actions and a reference to the
  // original chat run. A message body can never select a task or a command.
  #tracked(row, item, detail = false, { messages, cardSession, includeUsage } = {}) {
    const target = row.target;
    const ordinary = !row.followUp && ordinaryWatch(row.definition.source);
    const enabled = row.sequence
      ? this.sequences.enabled
      : row.followUp
        ? this.enabled
        : ordinary || this.pricesEnabled;
    const actions = taskActions(row, item, enabled, this.host.now());
    const tracking = { group: taskGroup(item), actions };
    if (row.definition?.action === "agent_run") tracking.action = "agent_run";
    if (!detail && ordinary && row.definition.predicate.op === "missing_daily")
      tracking.condition = { op: "missing_daily" };
    const event = (id) => {
      if (!id || target.kind !== "chat") return;
      const key = JSON.stringify([target.profileId, target.sessionId, id]);
      if (messages?.has(key)) return messages.get(key);
      const e = this.host.transcripts.getEvent(target.profileId, target.sessionId, id);
      const visible = e?.kind === "user" && !e.contextExcluded && !e.content?.redacted ? e : null;
      messages?.set(key, visible);
      return visible;
    };
    const edited = row.sequence?.edits.at(-1) ?? target.updateMessageId;
    const anchor = event(edited ?? target.messageId);
    if (typeof anchor?.runId === "string" && /^[a-zA-Z0-9][\w.:-]{0,255}$/u.test(anchor.runId)) {
      tracking.anchorRunId = anchor.runId;
      tracking.updated = !!edited;
      if (edited) {
        const update = this.host.store.trackingChatUpdate(row.id);
        tracking.changes = update.changes;
        if (cardSession === target.sessionKey && update.scheduleChange)
          tracking.scheduleChange = update.scheduleChange;
      }
      // Only the original chat needs an inline trigger. Keep all free text,
      // observed prices, external URLs and mailbox data out of the list.
      if (cardSession && cardSession === target.sessionKey && !row.followUp) {
        const { predicate, intervalMs, confirmation, source } = row.definition;
        tracking.trigger = { op: predicate.op, intervalMs, confirmation };
        // Connector labels are user-editable. Only a bound source may supply a brand icon.
        if (
          source.kind === "connector_event" &&
          row.binding?.provider === "agently-mail" &&
          source.slug === "NEW_MAIL"
        )
          tracking.trigger.provider = "agently-mail";
        if (source.kind === "product_offer" && ["lt", "lte"].includes(predicate.op)) {
          Object.assign(tracking.trigger, { target: predicate.value, currency: source.currency });
        }
      }
    }
    if (detail) {
      Object.assign(tracking, this.host.store.trackingDetail(row));
      if (this.#canSetModel(row)) {
        const modelBindingIds = this.host.reviewBindings(target.profileId);
        if (modelBindingIds.length || row.modelSelection) {
          actions.push("set_model");
          tracking.modelSelection = row.modelSelection ?? null;
          tracking.modelBindingIds = modelBindingIds;
        }
      }
      tracking.access =
        tracking.group === "history"
          ? "closed"
          : item.reason === "WATCH_SOURCE_DENIED" || (!row.binding && !row.sequence)
            ? "required"
            : "bound";
      // A grant can be removed after a probe but before the next scheduled
      // check. The original instruction can also contain the log path.
      const logPath = row.definition?.diagnosticLog?.path;
      if (logPath && tracking.access === "bound") {
        try {
          this.validateWatch(row);
        } catch {
          tracking.access = "required";
        }
      }
      // Project only a sanitized excerpt; credentials, raw evidence and
      // messages excluded from context never enter the management response.
      const text = event(target.sourceMessageIds?.[0] ?? target.messageId)?.content?.text;
      if ((!logPath || tracking.access === "bound") && text && this.host.sanitize(text)) {
        const visible = this.host.projectText(target, text);
        if (visible === text) {
          // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
          const excerpt = Array.from(text.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim())
            .slice(0, 400)
            .join("");
          if (excerpt) tracking.instruction = excerpt;
        }
      }
      if (tracking.action === "agent_run") {
        const latest = this.host.store.latestExecution(row);
        if (latest) {
          const { executionSummary, executionUsage } = require("./watch-agent-execution");
          const summary = executionSummary(latest);
          if (tracking.access !== "bound" || !this.host.sanitize(JSON.stringify(summary))) {
            delete summary.delivered;
            delete summary.pending;
          }
          // Only diagnostic requests read the ledger. Its numeric rows have
          // separate validation and do not consume the file-name sanitizer budget.
          if (includeUsage) {
            const usage = executionUsage(latest, row, this.host.getRunUsage);
            if (usage) summary.usageBreakdown = usage;
          }
          tracking.lastRun = summary;
        }
        if (tracking.instruction && tracking.access === "bound") {
          const update = event(target.updateMessageId)?.content?.text;
          tracking.assignment = {
            text: tracking.instruction,
            messageId: target.sourceMessageIds?.[0] ?? target.messageId,
          };
          if (
            update &&
            this.host.sanitize(update) &&
            this.host.projectText(target, update) === update
          ) {
            // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character regex
            const excerpt = Array.from(update.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim())
              .slice(0, 400)
              .join("");
            if (excerpt) tracking.assignment.updates = [excerpt];
          }
        }
      }
      if (!row.followUp) {
        const { predicate, confirmation, dailyDigest } = row.definition;
        if (dailyDigest) tracking.dailyDigest = dailyDigest;
        if (
          logPath &&
          tracking.access === "bound" &&
          this.host.sanitize(logPath) === logPath &&
          this.host.projectText(target, logPath) === logPath
        )
          tracking.diagnosticLog = { path: logPath };
        const { op, value, unit } = predicate;
        tracking.condition = { op };
        if (op === "stale_for") tracking.condition.durationMs = predicate.durationMs;
        if (predicate.timeZone) tracking.condition.timeZone = predicate.timeZone;
        if (op === "missing_daily") {
          tracking.condition.localTime = predicate.localTime;
          if (row.checkpoint?.fromAt) tracking.condition.fromAt = row.checkpoint.fromAt;
        }
        if (row.definition.source.kind === "github_activity") {
          const { owner, repo, branch } = row.definition.source;
          const reference = owner + "/" + repo + (branch ? " · " + branch : "");
          tracking.condition.fromAt = predicate.at - predicate.durationMs;
          if (
            this.host.sanitize(reference) === reference &&
            this.host.projectText(target, reference) === reference
          )
            tracking.condition.value = reference;
        }
        if (Number.isFinite(value)) tracking.condition.value = value;
        else if (
          typeof value === "string" &&
          value.length <= (op === "missing_daily" ? 255 : 120) &&
          value.trim() &&
          // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
          !/[\u0000-\u001f\u007f]/u.test(value) &&
          this.host.sanitize(value) &&
          this.host.projectText(target, value) === value
        )
          tracking.condition.value = value;
        if (typeof unit === "string" && /^[A-Za-z0-9%_-]{1,16}$/u.test(unit))
          tracking.condition.unit = unit;
        if (Number.isSafeInteger(confirmation)) tracking.condition.confirmation = confirmation;
      }
    }
    if (
      ordinary &&
      row.definition.additionalPage &&
      target.kind === "chat" &&
      ((detail && tracking.access === "bound") ||
        (!detail && cardSession === target.sessionKey && tracking.anchorRunId))
    ) {
      const { url, elementId } = row.definition.additionalPage;
      if (
        [url, elementId].every(
          (field) =>
            this.host.sanitize(field) === field && this.host.projectText(target, field) === field,
        )
      )
        tracking.additionalPage = { url, elementId };
    }
    return { ...item, tracking };
  }

  // A task may move to either side of a page boundary during a check.
  // Keep only remaining IDs, never projections or authorization decisions.
  #pages = new Map();
  #pageIds = 0;

  #dropPage(key) {
    const page = this.#pages.get(key);
    if (!page) return;
    clearTimeout(page.timer);
    this.#pageIds -= page.remaining.size;
    this.#pages.delete(key);
  }

  #savePage(scope, remaining) {
    if (remaining.size > MAX_PAGE_IDS) fail("WATCH_UNAVAILABLE");
    while (this.#pages.size >= MAX_PAGES || this.#pageIds + remaining.size > MAX_PAGE_IDS) {
      this.#dropPage(this.#pages.keys().next().value);
    }
    const key = "page-" + randomBytes(32).toString("hex");
    const timer = setTimeout(() => this.#dropPage(key), PAGE_TTL_MS);
    timer.unref();
    this.#pages.set(key, { scope, remaining, expiresAt: this.host.now() + PAGE_TTL_MS, timer });
    this.#pageIds += remaining.size;
    return key;
  }

  #list(filter, agentId, history = false, remaining) {
    const items = [];
    // Reuse only exact target proofs inside one synchronous list read.
    // A sequence has additional source dependencies and always checks them.
    const targets = new Set(),
      messages = new Map();
    const rows = agentId
      ? this.host.store.trackingRows(filter.profileId, history, filter.sessionKey)
      : this.host.store.hasFollowUps
        ? this.store.list({ ...filter, activeOnly: true })
        : [];
    for (const row of rows) {
      if (remaining && !remaining.has(row.id)) continue;
      if (row.target.kind !== (filter.scope?.kind ?? "chat")) continue;
      const ordinary = offerId(row.id) && ordinaryWatch(row.definition.source);
      if (!this.host.store.hasFollowUps && !ordinary) continue;
      try {
        if (plan.isSequence(row)) this.sequences.checkTarget(row);
        else {
          const key = JSON.stringify([ordinary, row.target]);
          if (!targets.has(key)) {
            this.checkTarget(row.target, ordinary);
            targets.add(key);
          }
        }
      } catch (error) {
        if (["WATCH_ACCESS_DENIED", "WATCH_TARGET_INVALID"].includes(error.code)) continue;
        throw error;
      }
      const item = offerId(row.id) ? this.#watchItem(row, agentId) : this.#item(row, !!agentId);
      items.push(
        agentId
          ? this.#tracked(row, item, false, { messages, cardSession: filter.sessionKey })
          : item,
      );
    }
    return items.sort(compareTasks);
  }

  forConversation(target) {
    if (target.kind === "group") return this.sequences.enabled ? this.#list({ scope: target }) : [];
    if (
      this.privateSession(target.sessionKey) ||
      this.host.sessions.getCronSessionOrigin?.(target.sessionKey)
    )
      return [];
    return this.#list({ scope: target });
  }

  #capabilities({ agentId, account, source = "composio" }) {
    const disabled = require("./follow-up-protocol").disabledCapabilities();
    if (!this.host.running || !this.host.store.hasFollowUps) return disabled;
    const profile = this.host.products
      .listAgentProfilesReadOnly()
      .find((row) => row.agentId === agentId);
    if (!profile?.enabled) return disabled;
    let model = false;
    try {
      model = !!(
        this.canDraft &&
        this.host.generateReview &&
        this.host.resolveReview?.(profile.id)?.fingerprint
      );
    } catch {
      /* Deadline-only watches do not require a model. */
    }
    if (!account)
      return model && !this.acceptance
        ? {
            ...disabled,
            supported: true,
            sources: ["product_offer", "github_pr", "workspace_file"],
          }
        : disabled;
    if (!this.enabled) return disabled;
    try {
      if (source === "native_gmail") {
        if (this.acceptance) return disabled;
        const definition = { source: { kind: "connector_event", slug: NATIVE_SLUG, account } };
        const route = this.host.connectors?.nativeGmailRoute({
          target: { profileId: profile.id },
          definition,
        });
        if (!route?.binding?.scope) return disabled;
        return {
          ...disabled,
          supported: true,
          sources: [source],
          deadline: true,
          analyze: model,
          draft: model && !!this.draftCrypto,
        };
      }
      const binding = this.host.composio?.followUpBinding(profile.id, account);
      if (!binding) return disabled;
      const draft = model && !!this.draftCrypto;
      const approve =
        draft &&
        this.delivery.enabled &&
        this.delivery.sender.canApprove?.({ profileId: profile.id, account, binding }) === true;
      if (this.acceptance)
        return approve
          ? { supported: true, sources: [source], deadline: true, analyze: false, draft, approve }
          : disabled;
      return { supported: true, sources: [source], deadline: true, analyze: model, draft, approve };
    } catch {
      return disabled;
    }
  }

  async handle(method, input, desktop) {
    const args = validateParams(method, input);
    if (method === "followUp.capabilities") return this.#capabilities(args);
    // A disabled scheduler must not strand already created items or drafts.
    const paged = args.limit !== undefined || args.cursor !== undefined;
    const listing = method === "followUp.list";
    const watchRequest = offerId(args.id);
    if (
      !this.host.running ||
      (!this.host.store.hasFollowUps && !listing && !watchRequest && !GRANTS.has(method)) ||
      (!this.enabled && method === "followUp.command" && !watchRequest && args.action !== "cancel")
    )
      fail("WATCH_UNAVAILABLE");
    const profile = this.host.products
      .listAgentProfilesReadOnly()
      .find((row) => row.agentId === args.agentId);
    if (!profile?.enabled) fail("WATCH_ACCESS_DENIED");
    if (GRANTS.has(method)) {
      const permissions = this.delivery.sender?.permissions;
      if (!desktop?.checkApproval || !permissions) fail("WATCH_ACCESS_DENIED");
      await desktop.checkApproval(true);
      const check = () => {
        desktop.assertCurrent();
        const current = this.host.products.getAgentProfile(profile.id);
        if (
          !this.host.running ||
          !current?.enabled ||
          current.agentId !== args.agentId ||
          (args.enable &&
            !this.#capabilities({ agentId: args.agentId, account: args.account }).draft)
        )
          fail("WATCH_ACCESS_DENIED");
      };
      const apply = () => permissions.handle(method, args, profile.id, check);
      const result =
        method === "followUp.setGrant"
          ? await this.host.composio.serializeChange(apply)
          : await apply();
      if (!result.accounts) return result;
      const canGrant =
        this.delivery.enabled &&
        this.host.composio.receiving &&
        this.#capabilities({ agentId: args.agentId }).supported &&
        !!this.draftCrypto;
      return { ...result, canGrant: !!canGrant };
    }
    if (method === "followUp.list") {
      const { cursor, agentId, sessionKey, view, state, limit = 50 } = args;
      const scope = paged
        ? digest([profile.id, agentId, sessionKey ?? null, view ?? null, state ?? null])
        : null;
      const previous = cursor && this.#pages.get(cursor);
      if (
        cursor &&
        (!previous || previous.scope !== scope || previous.expiresAt <= this.host.now())
      )
        fail("WATCH_INVALID");
      const visible = this.#list(
        { profileId: profile.id, sessionKey },
        agentId,
        view === "history",
        previous?.remaining,
      );
      const supported =
        args.view !== undefined || this.enabled || this.pricesEnabled || visible.length > 0;
      const items = args.state ? visible.filter((row) => row.state === args.state) : visible;
      if (!paged) return { supported, items };
      if (cursor) this.#dropPage(cursor);
      const nextCursor =
        items.length > limit
          ? this.#savePage(scope, new Set(items.slice(limit).map((row) => row.id)))
          : null;
      return { supported, items: items.slice(0, limit), nextCursor };
    }
    if (watchRequest) {
      let watch = this.host.store.get(args.id);
      if (
        !watch ||
        watch.target.profileId !== profile.id ||
        watch.state === "draft" ||
        (method === "followUp.detail" &&
          args.sessionKey &&
          (watch.target.kind !== "chat" || watch.target.sessionKey !== args.sessionKey))
      )
        fail("WATCH_NOT_FOUND");
      const ordinary = ordinaryWatch(watch.definition.source);
      this.checkTarget(watch.target, ordinary);
      if (method === "followUp.command") {
        if (!ordinary && !this.pricesEnabled && args.action === "watch_resume")
          fail("WATCH_ACCESS_DENIED");
        const current = () => {
          desktop?.assertCurrent?.();
          this.checkTarget(watch.target, true);
        };
        try {
          if (args.action === "set_model") {
            await this.#setModel(watch, args, current);
          } else if (args.action === "watch_retry") {
            const store = this.host.store;
            current();
            store.operation(
              "watch-panel:" + args.operationId,
              watch.id,
              [args, watch.target],
              () => {
                const live = store.require(watch.id, watch.target, args.expectedRevision);
                if (this.#watchProblem(live)?.retryEventId !== args.eventId) revisionConflict();
                return store.retryTracking(live, args.eventId);
              },
            );
            this.host.wake();
          } else await this.host.manageTrackingWatch(watch, args, current);
        } catch (error) {
          if (error.code === "WATCH_CONFLICT") revisionConflict();
          throw error;
        }
        current();
        watch = this.host.store.require(watch.id, watch.target);
      }
      const detail = method === "followUp.detail";
      const item = this.#tracked(
        watch,
        this.#watchItem(watch, args.agentId, detail, args.sessionKey),
        detail,
        { includeUsage: args.includeUsage === true },
      );
      if (
        detail &&
        args.sessionKey &&
        item.kind === "workspace_file" &&
        item.tracking.access === "bound" &&
        this.host.canPreviewFile(watch, item.investigation.version)
      )
        item.tracking.actions.push("view_file");
      if (args.readVersion) {
        if (
          !item.tracking.actions.includes("view_file") ||
          args.readVersion !== item.investigation.version
        )
          fail("WATCH_ACCESS_DENIED");
        item.tracking.filePreview = await this.host.previewTrackingFile(watch, args.readVersion);
        this.checkTarget(watch.target);
      }
      if (
        detail &&
        item.kind === "github_pr" &&
        item.investigation.reviews > 0 &&
        item.tracking.timeline.some((event) => event.kind === "analyzed")
      ) {
        item.tracking.actions.push("view_report");
      }
      return { item };
    }
    let row = this.#get(args.id, profile.id);
    if (
      method === "followUp.detail" &&
      args.sessionKey &&
      row.target.sessionKey !== args.sessionKey
    )
      fail("WATCH_NOT_FOUND");
    if (method === "followUp.command" && args.action === "set_model") {
      row = await this.#setModel(row, args, () => {
        desktop?.assertCurrent?.();
        this.#get(args.id, profile.id);
      });
      return { item: this.#tracked(row, this.#item(row, !plan.isSequence(row))) };
    }
    if (plan.isSequence(row)) {
      if (DESKTOP.has(method)) fail("WATCH_ACCESS_DENIED");
      if (method === "followUp.command") row = await this.#command(row, args);
      return {
        item: this.#tracked(
          row,
          this.#item(row, false, method === "followUp.detail"),
          method === "followUp.detail",
        ),
      };
    }
    if (DESKTOP.has(method))
      return { item: this.#item(await this.delivery.handle(method, row, args, desktop)) };
    if (method === "followUp.command") {
      row = await this.#command(row, args);
      return { item: this.#tracked(row, this.#item(row, true)) };
    }
    let draft;
    if (row.state === "awaiting_user" && row.draft) {
      await this.verifyDraft(row);
      draft = await readDraft(this.draftCrypto, row);
      this.#currentDraft(row);
      if (
        !this.host.sanitize(draft.body) ||
        this.host.projectText(row.target, draft.body) !== draft.body
      )
        fail("WATCH_SOURCE_DENIED");
      row = await this.delivery.review(row, draft);
      this.#currentDraft(row);
    }
    const metadata = this.delivery.metadata(row);
    return {
      item: this.#tracked(
        row,
        {
          ...this.#item(row, true),
          progress: this.store.progress(row),
          ...metadata,
          ...(draft && { draft }),
        },
        true,
      ),
    };
  }

  async tool(name, args, ctx) {
    if (!this.enabled) fail("WATCH_UNAVAILABLE");
    const { target, operationId, current } = ctx;
    if (target.kind === "group") {
      if (
        !this.sequences.enabled ||
        (name === "watch_prepare" && args.followUp.kind !== "sequence") ||
        (name === "watch_create" && !args.followUp.sourceRef.startsWith("sequence-ref-"))
      )
        fail("WATCH_ACCESS_DENIED");
      this.validate(target);
      if (name === "watch_update") this.host.setupRequests.assertLatest(target);
    } else this.checkTarget(target);
    current();
    if (name === "watch_prepare") return this.#prepare(args, ctx);
    if (name === "watch_create") return this.#activate(args, ctx);
    let row = this.#get(args.watchId, target.profileId, target);
    if (plan.isSequence(row) && name === "watch_get")
      return { followUp: this.#item(row, false, true) };
    if (plan.isSequence(row) && name === "watch_history") {
      const steps = plan.completed(row.sequence.steps);
      const end = Math.min(args.cursor ?? steps.length, steps.length),
        start = Math.max(0, end - (args.limit ?? 10));
      return {
        steps: plan.project(steps.slice(start, end).reverse()),
        nextCursor: start || null,
        delivery: row.outbox?.state ?? null,
      };
    }
    if (name === "watch_get")
      return { followUp: { ...this.#item(row), progress: this.store.progress(row) } };
    if (name === "watch_history")
      return { ...this.store.history(row.id, args), delivery: row.outbox?.state ?? null };
    if (name === "watch_update") {
      row = await this.#command(
        row,
        {
          id: row.id,
          operationId,
          expectedRevision: args.expectedRevision,
          agentId: this.host.products.getAgentProfile(target.profileId).agentId,
          ...args.followUp,
        },
        current,
        { target, sourceQuote: args.sourceQuote },
      );
    }
    return { followUp: this.#item(row) };
  }

  async #prepare(args, { target, run, request, current, signal }) {
    const { followUp: rule } = args;
    const setups = this.host.setupRequests;
    if (replyDecision(request.message.text) === "cancel") {
      return setups.prepare(target, { cancel: true, setupId: request.setupId }, request, run.id);
    }
    if (rule.deadlineAt <= this.host.now() || !this.host.sanitize(JSON.stringify(rule))) fail();
    if (rule.kind === "sequence") return this.sequences.prepare(rule, target, request, run);
    this.#features(rule, target);
    const native = rule.source === "native_gmail";
    const instruction = request.requirements ?? request.quote;
    if (
      native &&
      (!this.host.connectors ||
        !/(?:原生\s*Gmail|native[_\s-]+gmail)/iu.test(instruction) ||
        (rule.onReply === "analyze" &&
          !/(?:分析|总结|摘要|概括|解读|提炼|analy[sz]e|summari[sz]e|summary)/iu.test(
            instruction,
          )) ||
        (rule.ifNoReply === "draft" && !/(?:草稿|起草|拟[一封写]|draft)/iu.test(instruction)))
    )
      fail("WATCH_ACCESS_DENIED");
    const source = native
      ? { kind: "connector_event", account: rule.account, slug: NATIVE_SLUG }
      : { kind: "composio_trigger", account: rule.account, slug: SLUG };
    const definition = normalizeDefinition({
      name: rule.name,
      source: { ...source, config: {} },
      predicate: { op: "new_event" },
    });
    const provider = this.#provider(definition);
    const { binding, mail, reason, reply } = await this.reader({ definition }).bind(
      { ...rule, profileId: target.profileId },
      signal,
    );
    current();
    this.checkTarget(target);
    if (rule.deadlineAt <= mail.sentAt || !provider.authorized({ target, definition, binding }))
      fail("WATCH_SOURCE_DENIED");
    if (reason === "history_gap" && !reply && !rule.fromNow) fail("WATCH_FOLLOW_UP_COVERAGE");
    const sendFingerprint = await this.delivery.capability(target, rule, binding, mail, signal);
    current();
    if (!provider.authorized({ target, definition, binding })) fail("WATCH_SOURCE_DENIED");
    const preview = {
      ...rule,
      from: mail.email,
      recipient: mail.recipient,
      subject: mail.subject,
      sentAt: mail.sentAt,
      coverage: rule.fromNow ? "from_activation" : "from_sent",
      reason: reason ?? null,
      alreadyReplied: !!reply,
    };
    if (!this.host.sanitize(JSON.stringify(preview))) fail("WATCH_SOURCE_DENIED");
    const sourceRef =
      "mail-ref-" +
      digest([randomUUID(), destinationKey(target), rule, binding.scope, mail.envelope]);
    return setups.prepare(
      target,
      { source, definition, setupId: request.setupId },
      request,
      run.id,
      {
        followUp: rule,
        preview,
        sourceRef,
        scope: binding.scope,
        envelope: mail.envelope,
        ...(sendFingerprint && { sendFingerprint }),
        followUpOwner: { profileId: target.profileId, sessionId: target.sessionId },
      },
    );
  }

  async #activate(args, { target, request, current, signal }) {
    const { host } = this;
    const { setup } = host.setupRequests.read(target, args.setupId);
    if (
      !setup.followUp ||
      setup.sourceRef !== args.followUp.sourceRef ||
      setup.id !== request.setupId
    )
      fail("WATCH_SETUP_STALE");
    this.checkPreview(target, setup);
    if (setup.state === "created")
      return { followUp: this.#item(this.#get(setup.watchId, target.profileId, target)) };
    if (replyDecision(request.message.text) === "cancel") {
      host.store.saveSetup(target, { ...setup, state: "canceled" });
      fail("WATCH_CANCELED");
    }
    if (!host.setupRequests.confirmed(setup, request)) fail("WATCH_SETUP_CONFIRM");
    if (
      !request.choice &&
      host.store
        .pendingSetups(target)
        .some(
          (other) =>
            other.id !== setup.id &&
            other.awaitingReplyTo === setup.awaitingReplyTo &&
            (target.kind === "group" || other.confirmationQuestionId),
        )
    )
      fail("WATCH_SETUP_AMBIGUOUS");
    host.setupRequests.assertContinuation(target, setup, request.message);
    const { followUp, proposal: definition } = setup;
    if (!plan.isSequence(setup)) this.#features(followUp, target);
    const id = "follow-" + digest([destinationKey(target), setup.id, setup.sourceRef]);
    if (host.setups.has(id)) return host.setups.get(id);
    const owner = { ...target, sourceMessageIds: [...new Set(setup.refs.map((ref) => ref.id))] };
    const verify = () => {
      current();
      if (owner.kind === "group") this.validate(owner);
      else this.checkTarget(owner);
      if (signal?.aborted || digest(host.store.getSetup(target, setup.id)) !== digest(setup))
        fail("WATCH_SETUP_STALE");
      if (followUp.deadlineAt <= host.now()) fail("WATCH_SETUP_STALE");
    };
    if (plan.isSequence(setup)) {
      verify();
      return { followUp: this.#item(this.sequences.activate(setup, owner, id)) };
    }
    const activate = async () => {
      verify();
      const { binding, mail, reply, reason } = await this.reader({ definition }).bind(
        { ...followUp, profileId: owner.profileId },
        signal,
      );
      verify();
      if (mail.envelope !== setup.envelope || binding.scope !== setup.scope)
        fail("WATCH_SETUP_STALE");
      const sendFingerprint = await this.delivery.capability(
        owner,
        followUp,
        binding,
        mail,
        signal,
      );
      const sendGrant =
        sendFingerprint &&
        this.delivery.sender.permissions?.current(owner.profileId, followUp.account, binding.scope)
          ?.grant;
      verify();
      if (sendFingerprint !== (setup.sendFingerprint ?? null)) fail("WATCH_SETUP_STALE");
      if (reason === "history_gap" && !reply && !followUp.fromNow) fail("WATCH_FOLLOW_UP_COVERAGE");
      const commit = (subscription) => {
        verify();
        if (!sameBinding(binding, subscription) || subscription.mailbox?.email !== mail.email)
          fail("WATCH_SOURCE_DENIED");
        if (
          sendFingerprint &&
          this.delivery.sender.permissions &&
          (!sendGrant ||
            this.delivery.sender.permissions.current(
              owner.profileId,
              followUp.account,
              binding.scope,
            )?.grant !== sendGrant)
        )
          fail("WATCH_SEND_UNAVAILABLE");
        const row = this.store.create(
          {
            id,
            target: owner,
            definition,
            followUp,
            refs: setup.refs,
            binding: { ...binding, triggerId: subscription.triggerId },
            source: mail,
            fact: reply ?? null,
            ...(sendFingerprint && { sendFingerprint, ...(sendGrant && { sendGrant }) }),
            state: "waiting",
            nextDueAt: host.now(),
            force: true,
          },
          "activate:" + id,
          [id, setup.sourceRef],
          () => host.store.completeSetup(target, setup, id, digest(followUp)),
        );
        host.wake();
        return { followUp: this.#item(row) };
      };
      if (this.acceptance)
        return commit(
          this.acceptance.existingSubscription(owner.profileId, followUp.account, binding),
        );
      return host.subscribeTracking(
        { target: owner, definition, binding, followUp },
        this.#provider(definition),
        signal,
        verify,
        commit,
      );
    };
    const work = activate();
    host.setups.set(id, work);
    try {
      return await work;
    } finally {
      host.setups.delete(id);
    }
  }

  #currentDraft(row) {
    this.checkAccess(row);
    if (
      !this.draftCrypto ||
      row.state !== "awaiting_user" ||
      !row.draft ||
      this.store.hasPending(row) ||
      this.store.get(row.id)?.revision !== row.revision
    )
      revisionConflict();
  }

  async verifyDraft(row, signal = AbortSignal.timeout(30_000)) {
    this.#currentDraft(row);
    // A late reply invalidates the draft even when push is disconnected.
    const result = await this.reader(row).check(this.runner.input(row, true), signal);
    this.#currentDraft(row);
    if (!require("./tracking-execution").verifiedAbsence(row, result, this.host.now())) {
      this.store.signal(row.id, row.epoch, randomUUID());
      this.host.wake();
      if (
        row.followUp.ifNoReply === "draft_for_approval" &&
        (result.status === "replied" || result.status === "late")
      )
        throw serviceError("WATCH_ALREADY_REPLIED", "对方已回复，催信已失效");
      revisionConflict();
    }
    return result.checkedAt;
  }

  async #command(row, args, current = () => {}, origin) {
    const { action, operationId, expectedRevision, deadlineAt, timeZone } = args;
    const key = "command:" + operationId;
    const prior = this.store.replay(key, row.id, args);
    if (prior) return prior;
    if (
      expectedRevision !== row.revision ||
      TERMINAL.has(row.state) ||
      row.state === "executing" ||
      row.reason === "SEND_UNCERTAIN"
    )
      revisionConflict();
    const now = this.host.now();
    let change = { epoch: row.epoch + 1, reason: null, failures: 0, force: true, nextDueAt: null };
    const commit = () => {
      current();
      this.checkTarget(row.target);
      const result = this.store.patch(row, change, key, args);
      if (change.epoch) this.runner.abort(row.id);
      this.host.wake();
      return result;
    };
    if (plan.isSequence(row)) change = this.sequences.change(row, args, origin);
    else if (action === "cancel") {
      change.state = "canceled";
    } else if (action === "defer" || action === "check_now") {
      // A check changes neither the reply deadline nor the scope of the
      // commission. Retain queued hints for the same epoch and force a read.
      if (
        row.state !== "waiting" ||
        (row.reason && row.reason !== "deferred") ||
        (action === "check_now" && row.reason !== "deferred") ||
        row.draft ||
        row.action
      )
        revisionConflict();
      this.checkAccess(row);
      if (action === "defer" && (args.checkAt <= now || args.checkAt >= row.followUp.deadlineAt))
        fail();
      change = {
        reason: action === "defer" ? "deferred" : null,
        nextDueAt: action === "defer" ? args.checkAt : now,
        force: true,
      };
    } else if (
      action === "pause" &&
      ["waiting", "checking", "processing", "awaiting_user", "needs_attention"].includes(row.state)
    ) {
      change.state = "paused";
    } else if (action === "edit" && row.state === "awaiting_user" && this.canDraft) {
      if (
        !this.host.sanitize(args.body) ||
        this.host.projectText(row.target, args.body) !== args.body
      )
        fail("WATCH_SOURCE_DENIED");
      await this.verifyDraft(row);
      const draft = await sealDraft(this.draftCrypto, row, args.body, row.draft.version + 1);
      this.#currentDraft(row);
      change = { draft, action: null };
    } else if (
      (action === "resume" && row.state === "paused") ||
      (action === "retry" && row.state === "needs_attention") ||
      (action === "reschedule" && ["waiting", "needs_attention", "paused"].includes(row.state))
    ) {
      this.#features(row.followUp, row.target, row.modelSelection);
      if (action === "retry" && retryableDraft(row)) {
        this.checkAccess(row);
        // The encryption envelope is bound to this epoch. A retry requests
        // only verification, and cannot re-enable the old send permission.
        change = {
          state: "waiting",
          reason: null,
          action: null,
          failures: 0,
          force: true,
          nextDueAt: now,
        };
        return commit();
      }
      if (action === "reschedule") {
        if (deadlineAt <= now || deadlineAt <= row.source.sentAt) fail();
        change.version = row.version + 1;
        change.followUp = { ...row.followUp, deadlineAt, timeZone };
      }
      if (action === "reschedule" && row.state === "paused") change.state = "paused";
      else {
        if (!row.binding && row.restoredScope) {
          const signal = AbortSignal.timeout(30_000);
          const provider = this.#provider(row.definition);
          const binding = await provider.preview(row, signal);
          if (binding.scope !== row.restoredScope) fail("WATCH_SOURCE_DENIED");
          const verify = () => {
            current();
            this.checkTarget(row.target);
            if (this.store.get(row.id)?.revision !== row.revision) revisionConflict();
          };
          verify();
          return this.host.subscribeTracking(
            { ...row, binding },
            provider,
            signal,
            verify,
            (subscription) => {
              if (
                !sameBinding(binding, subscription) ||
                subscription.mailbox?.email !== row.source.email
              )
                fail("WATCH_SOURCE_DENIED");
              change.binding = { ...binding, triggerId: subscription.triggerId };
              this.checkAccess({ ...row, ...change });
              change.state = "waiting";
              change.nextDueAt = now;
              return commit();
            },
          );
        }
        this.checkAccess({ ...row, ...change });
        change.state = "waiting";
        change.nextDueAt = now;
        if (action === "reschedule" && row.reason === "deferred" && row.nextDueAt > now) {
          // Moving a deadline cannot silently resume polling. If it moves
          // ahead of a requested wait, check once at the new deadline.
          change.reason = "deferred";
          change.nextDueAt = Math.min(row.nextDueAt, deadlineAt);
        }
      }
    } else revisionConflict();
    return commit();
  }
}

module.exports = { FollowUpService };
