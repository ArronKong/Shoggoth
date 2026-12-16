"use strict";

const { randomUUID } = require("node:crypto");
const { digest, fail } = require("./condition-watch-protocol");
const { validSteps, offerId } = require("./follow-up-protocol");
const { serviceError } = require("./security");
const { followUpProgress } = require("./watch-notice-progress");
const plan = require("./follow-up-sequence");
const { groupProof, groupSourceProof, groupReceipt, publicWatch } = require("./follow-up-group");

class FollowUpSequences {
  constructor(service) {
    this.service = service;
    this.host = service.host;
    this.store = service.store;
  }

  get enabled() {
    return this.service.enabled && this.service.pricesEnabled;
  }

  checkTarget(row) {
    if (row.target.kind === "group") {
      this.service.validate(row.target);
      if (row.sequence.proof !== groupProof(this.host, row.target, row.sequence.edits))
        fail("WATCH_TARGET_INVALID");
      return;
    }
    this.service.checkTarget(row.target);
    for (const id of row.sequence.edits)
      this.service.checkTarget({ ...row.target, updateMessageId: id });
  }

  publishGroup(row, watchId) {
    const { target, outbox } = row;
    this.checkTarget(row);
    const eventId = outbox.id.slice("notice-".length);
    const receipt = () => groupReceipt(this.host, target, watchId, eventId, outbox.text);
    if (!receipt())
      this.host.groups.publishWatchReply({
        target,
        watchId,
        eventId,
        text: outbox.text,
        watchDetails: { title: row.followUp.name, sources: [] },
        watchProgress: followUpProgress(row),
      });
    this.checkTarget(row);
    const saved = receipt();
    if (!saved) fail("WATCH_DELIVERY_UNAVAILABLE");
    this.store.patch(row, { outbox: { ...outbox, state: "published", eventId: saved.messageId } });
  }

  #bind(target, steps, { previous = [], quote, allowElapsed = false } = {}) {
    if (!this.enabled) fail("WATCH_UNAVAILABLE");
    const single = new Set();
    const authorized = previous.flatMap(plan.sources);
    const bind = (watchId) => {
      const watch = offerId(watchId);
      const source = (watch ? this.host.store : this.store).get(watchId);
      if (
        !source ||
        plan.isSequence(source) ||
        !plan.sameConversation(target, source.target) ||
        !source.target.messageId ||
        single.has(watchId)
      )
        fail("WATCH_SOURCE_DENIED");
      const group = target.kind === "group";
      if (group) {
        if (!watch || !publicWatch(source.definition.source)) fail("WATCH_SOURCE_DENIED");
        this.service.validate(source.target);
      } else this.service.checkTarget(source.target);
      if (watch) {
        if (source.state !== "enabled" || !source.binding) fail("WATCH_SOURCE_DENIED");
        this.service.validateWatch(source);
        if (source.definition.stopAfterDelivery) single.add(watchId);
      } else {
        if (
          !["waiting", "checking", "processing"].includes(source.state) ||
          !["notify", "analyze"].includes(source.followUp.onReply)
        )
          fail("WATCH_SOURCE_DENIED");
        this.service.checkAccess(source);
        single.add(watchId);
      }
      const name = watch ? source.definition.name : source.followUp.name;
      if (!this.host.sanitize(name) || this.host.projectText(target, name) !== name)
        fail("WATCH_SOURCE_DENIED");
      if (
        quote !== undefined &&
        !authorized.some((s) => s.watchId === watchId && s.epoch === source.epoch) &&
        !quote.includes(name) &&
        !quote.includes(watchId)
      )
        fail("WATCH_SETUP_QUOTE");
      return {
        watchId,
        name,
        epoch: source.epoch,
        ...(group && { proof: groupSourceProof(this.host, source.target) }),
      };
    };
    const bound = steps.map((step) => {
      if (step.kind === "time") {
        if (!allowElapsed && step.at <= this.host.now()) fail("WATCH_INVALID");
        return { kind: "time", at: step.at, completedAt: null };
      }
      const primary = bind(step.watchId);
      const alternate = step.orWatchId ?? step.orWatch?.watchId;
      return {
        kind: "event",
        ...primary,
        completedAt: null,
        ...(alternate && {
          orWatch: bind(alternate),
          orNext: bind(step.orNextWatchId ?? step.orNext.watchId),
        }),
      };
    });
    if (plan.project(bound).some((s) => s.kind === "event" && Buffer.byteLength(s.name) > 320))
      fail("WATCH_INVALID");
    return bound;
  }

  checkPreview(target, setup) {
    if (setup.state === "created") return;
    const bound = this.#bind(target, setup.followUp.steps);
    if (digest(bound) !== digest(setup.boundSteps) || setup.followUp.deadlineAt <= this.host.now())
      fail("WATCH_SETUP_STALE");
  }

  prepare(rule, target, request, run) {
    const boundSteps = this.#bind(target, rule.steps);
    const preview = { ...rule, steps: plan.project(boundSteps) };
    if (!this.host.sanitize(JSON.stringify(preview))) fail("WATCH_SOURCE_DENIED");
    const source = { kind: "sequence" };
    const sourceRef = "sequence-ref-" + digest([randomUUID(), target, rule, boundSteps]);
    return this.host.setupRequests.prepare(
      target,
      { source, definition: { source }, setupId: request.setupId },
      request,
      run.id,
      {
        followUp: rule,
        boundSteps,
        preview,
        sourceRef,
        followUpOwner:
          target.kind === "group"
            ? {
                profileId: target.profileId,
                groupId: target.groupId,
                memberId: target.memberId,
                ownerScope: target.ownerScope,
              }
            : { profileId: target.profileId, sessionId: target.sessionId },
      },
    );
  }

  activate(setup, owner, id) {
    this.checkPreview(owner, setup);
    const { name, kind, timeZone, deadlineAt, maxWakes } = setup.followUp;
    const followUp = { name, kind, timeZone, deadlineAt, maxWakes };
    const now = this.host.now();
    const sequence = {
      steps: setup.boundSteps,
      wakes: 0,
      fromAt: now,
      afterEventSeq: this.store.sequenceWatermark(),
      reportDue: false,
      edits: [],
    };
    if (owner.kind === "group") sequence.proof = groupProof(this.host, owner);
    const row = this.store.create(
      {
        id,
        target: owner,
        definition: setup.proposal,
        followUp,
        sequence,
        state: "waiting",
        nextDueAt: plan.nextAt(sequence, followUp.deadlineAt, now),
      },
      "activate:" + id,
      [id, setup.sourceRef],
      () => this.host.store.completeSetup(owner, setup, id, digest(setup.followUp)),
    );
    this.host.wake();
    return row;
  }

  change(row, args, origin) {
    const { action } = args;
    const now = this.host.now();
    const { deadlineAt } = row.followUp;
    const patch = { epoch: row.epoch + 1, nextDueAt: null, reason: null };
    if (action === "cancel") return { ...patch, state: "canceled" };
    if (!this.enabled) fail("WATCH_UNAVAILABLE");
    if (action === "pause" && row.state === "waiting")
      return { ...patch, state: "paused", reason: "paused" };
    const edit = action === "replan";
    if (
      !(
        (edit && origin) ||
        (action === "resume" && row.state === "paused") ||
        (action === "retry" && row.state === "needs_attention")
      )
    )
      throw serviceError("REVISION_CONFLICT", "跟进状态已变化，请刷新");
    const sequence = structuredClone(row.sequence);
    const remaining = sequence.steps.filter((s) => s.completedAt === null);
    if (edit) {
      if (
        !remaining.length ||
        deadlineAt <= now ||
        !validSteps(args.steps, deadlineAt, "request") ||
        sequence.edits.length >= 32
      )
        fail("WATCH_INVALID");
      this.host.setupRequests.assertLatest(origin.target);
      this.host.setupRequests.message(origin.target, origin.target.messageId, false);
      sequence.edits.push(origin.target.messageId);
      if (row.target.kind === "group")
        sequence.proof = groupProof(this.host, row.target, sequence.edits);
      const steps = this.#bind(row.target, args.steps, {
        previous: remaining,
        quote: origin.sourceQuote,
      });
      sequence.steps = [...plan.completed(sequence.steps), ...steps];
      if (!validSteps(sequence.steps, deadlineAt, "store", row.target.kind === "group"))
        fail("WATCH_INVALID");
      patch.version = row.version + 1;
    } else if (deadlineAt > now) {
      const rebound = this.#bind(row.target, remaining, { allowElapsed: true });
      if (digest(rebound) !== digest(remaining)) fail("WATCH_SOURCE_DENIED");
    }
    sequence.fromAt = now;
    sequence.afterEventSeq = this.store.sequenceWatermark();
    if (action === "resume" && sequence.wakes >= row.followUp.maxWakes) sequence.wakes = 0;
    const paused = edit && row.state === "paused";
    return {
      ...patch,
      sequence,
      state: paused ? "paused" : "waiting",
      reason: paused ? row.reason : null,
      nextDueAt: paused ? null : plan.nextAt(sequence, deadlineAt, now),
    };
  }

  tick(row, now) {
    if (!this.enabled) {
      this.store.patch(row, { state: "paused", reason: "FOLLOW_UP_DISABLED", nextDueAt: null });
      return;
    }
    try {
      this.checkTarget(row);
    } catch {
      this.store.patch(row, {
        state: "failed",
        reason: "WATCH_TARGET_INVALID",
        nextDueAt: null,
        outbox: null,
      });
      return;
    }
    const change = plan.advance(row, now) ?? {};
    if (change.state === "paused") return this.store.patch(row, change);
    const next = { ...row, ...change };
    const { text, done, expired, final } = plan.report(next, now);
    if (row.outbox?.state === "pending") {
      // Reconcile the previous publication before rotating the single outbox.
      return this.store.patch(row, {
        ...change,
        nextDueAt: Math.max(now + 1000, row.outbox.nextAt ?? 0),
      });
    }
    const sequence = { ...next.sequence, reportDue: false };
    if (expired && !change.sequence && sequence.wakes < row.followUp.maxWakes) sequence.wakes++;
    let outbox;
    try {
      outbox = this.service.runner.notice(row, "sequence", text, [row.version, done, expired]);
    } catch (error) {
      if (error.code !== "WATCH_SOURCE_DENIED") throw error;
      return this.store.patch(row, {
        ...change,
        state: "needs_attention",
        reason: error.code,
        nextDueAt: null,
        outbox: null,
      });
    }
    // Freeze this report even if another step completes before publication.
    outbox.steps = {
      done,
      total: sequence.steps.length,
      next: expired ? "expired" : (plan.pending(sequence.steps)?.kind ?? "finished"),
    };
    return this.store.patch(row, {
      ...change,
      sequence,
      outbox,
      lastVerifiedAt: now,
      state: final ? "completed" : "waiting",
      reason: expired ? "deadline" : null,
      nextDueAt: final ? null : plan.nextAt(sequence, row.followUp.deadlineAt, now),
    });
  }
}

module.exports = { FollowUpSequences };
