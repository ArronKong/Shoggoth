"use strict";

const { randomUUID } = require("node:crypto");
const { MESSAGES, digest, fail, literalText } = require("./condition-watch-protocol");
const { gmailLink } = require("./composio-gmail-watch");
const { mailArrivalFact } = require("./notification-coordination");
const { isPublishedNoticeEvent, watchNoticeEventId } = require("./notice-delivery-controller");
const { generateFollowUp } = require("./follow-up-model");
const { writeNotice, validateCopy, desktopBody } = require("./watch-notification");
const { followUpProgress, modelFailureReason } = require("./watch-notice-progress");
const { groupReceipt } = require("./follow-up-group");
const { isSequence } = require("./follow-up-sequence");
const { verifiedAbsence, temporaryFailure } = require("./tracking-execution");
const { matchGmailSignal } = require("./follow-up-events");

const MAX_JOBS = 4;
const CHAT_HEAD_START_MS = 800;
const DELAY = 30_000;
const manualOnly = (row) =>
  row.state === "needs_attention" && (!row.nextDueAt || row.reason === "SEND_UNCERTAIN");
const polling = (row) => !manualOnly(row) && !["paused", "executing", "setup"].includes(row.state);
const mailCards = new Map([
  ["draft", "mail_draft"],
  ["sent", "mail_sent"],
  ["uncertain", "mail_uncertain"],
  ["reply", "mail_reply"],
  ["remind", "mail_reminder"],
  ["attention", "mail_attention"],
]);
const recoverOnPush = new Set([
  "history_gap",
  "history_expired",
  "message_missing",
  "automated",
  "branch",
  "bounce",
  "sender_unknown",
]);
const escapeText = (text) => literalText(text, 1800).replace(/[\\\[\]()*_\x60<>@~|#!]/gu, "\\$&");

class FollowUpRunner {
  constructor(service) {
    this.service = service;
    this.host = service.host;
    this.store = service.store;
    this.jobs = new Map();
    this.chatUntil = 0;
    this.yielding = false;
    this.afterCheck = "";
    this.afterDelivery = "";
    this.preferDelivery = false;
    this.capacityBlocked = false;
  }

  // One bounded head start per burst, even when chat.send.accept retries
  // or several windows are active. A running read is never interrupted.
  noteChat(now = performance.now()) {
    if (this.yielding || now < this.chatUntil) return;
    this.chatUntil = now + CHAT_HEAD_START_MS;
  }

  chatDelay(size, now = performance.now()) {
    return size >= MAX_JOBS ? Math.max(0, Math.ceil(this.chatUntil - now)) : 0;
  }

  nextWake() {
    if (this.jobs.size >= MAX_JOBS) return null; // completion re-arms the shared clock
    const at = this.store.nextWake();
    if (this.yielding && at != null)
      return Math.max(at, this.host.now() + Math.ceil(this.chatUntil - performance.now()));
    return at != null && (this.jobs.size || this.capacityBlocked)
      ? Math.max(at, this.host.now() + 500)
      : at;
  }

  abortProfile(profileId) {
    for (const job of this.jobs.values()) if (job.profileId === profileId) job.controller.abort();
  }

  abort(id) {
    this.jobs.get(id)?.controller.abort();
  }

  async close() {
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.allSettled([...this.jobs.values()].map((job) => job.promise));
  }

  resume() {
    for (const row of this.store.list({ activeOnly: true })) {
      if (!isSequence(row) && polling(row) && !(row.failures && row.nextDueAt > this.host.now()))
        this.store.signal(row.id, row.epoch, randomUUID(), this.host.now(), { recovery: true });
    }
  }

  refresh() {
    for (const row of this.store.list({ activeOnly: true })) {
      if (
        isSequence(row) ||
        row.state === "paused" ||
        row.state === "executing" ||
        row.reason === "SEND_UNCERTAIN"
      )
        continue;
      if (!this.service.authorized(row)) {
        this.abort(row.id);
        this.store.patch(row, {
          epoch: row.epoch + 1,
          state: "needs_attention",
          reason: "WATCH_SOURCE_DENIED",
          nextDueAt: null,
        });
      }
    }
  }

  accept(incoming, kind = "composio_trigger") {
    let changed = false;
    for (const row of this.store.list({ activeOnly: true })) {
      const key = matchGmailSignal(row, kind, incoming);
      if (
        !key ||
        !(polling(row) || (row.state === "needs_attention" && recoverOnPush.has(row.reason))) ||
        !this.service.authorized(row)
      )
        continue;
      if (this.store.signal(row.id, row.epoch, key) && row.reason !== "deferred") changed = true;
    }
    if (changed) this.host.wake();
  }

  tick(now, monotonic = performance.now()) {
    const due = this.store.due(now, 16, this.afterCheck);
    let outgoing = this.store.outgoing(now, 16, this.afterDelivery);
    // Use the existing watch clock. Keep small queues prompt and preserve
    // the original deadline, cursor and generation for every delayed check.
    if (this.chatDelay(due.length + outgoing.length, monotonic)) {
      this.yielding = true;
      return;
    }
    this.yielding = false;
    this.capacityBlocked = false;
    const checks = [];
    for (const row of due) {
      if (this.jobs.has(row.id)) continue;
      if (isSequence(row)) {
        this.service.sequences.tick(row, now);
        outgoing = null;
      } else checks.push(row);
    }
    outgoing ??= this.store.outgoing(now, 16, this.afterDelivery);
    // Remember the next lane across ticks, including when only one slot
    // opens at a time. An outbox with a due check is excluded by the store.
    while (this.jobs.size < MAX_JOBS && (checks.length || outgoing.length)) {
      const delivery = outgoing.length && (this.preferDelivery || !checks.length);
      const row = (delivery ? outgoing : checks).shift();
      if (this.jobs.has(row.id)) continue;
      if (this.host.trackingCapacity?.(row.target.profileId, "follow_up") === false) {
        this.capacityBlocked = true;
        continue;
      }
      if (delivery) {
        this.#start(row, (job) => this.#deliver(job));
        this.afterDelivery = row.target.profileId;
      } else {
        const force = row.force || this.store.hasPending(row);
        const claimed = this.store.claim(row, now);
        if (!claimed) continue;
        this.#start(claimed, (job) => this.#check(job, force));
        this.afterCheck = row.target.profileId;
      }
      this.preferDelivery = !delivery;
    }
  }

  #start(row, work) {
    const generation = this.host.generation;
    const controller = new AbortController();
    const job = { row, controller, profileId: row.target.profileId, signal: controller.signal };
    this.jobs.set(row.id, job);
    job.promise = Promise.resolve()
      .then(() => work(job))
      .catch((error) => this.host.onError(error))
      .finally(() => {
        this.jobs.delete(row.id);
        if (this.host.running && generation === this.host.generation) this.host.wake();
      });
  }

  input(row, force) {
    return {
      profileId: row.target.profileId,
      account: row.followUp.account,
      binding: row.binding,
      mail: row.source,
      deadlineAt: row.followUp.deadlineAt,
      force: !!force,
    };
  }

  #current(job) {
    const { row, signal } = job;
    if (signal.aborted || !this.host.running || this.store.get(row.id)?.revision !== row.revision)
      fail("WATCH_CANCELED");
    this.service.checkAccess(row);
  }

  notice(row, kind, summary, key = []) {
    const text = this.host.sanitize(
      "「" + escapeText(row.followUp.name) + "」" + escapeText(summary),
    );
    if (!text || this.host.projectText(row.target, text) !== text) fail("WATCH_SOURCE_DENIED");
    return {
      id: "notice-" + digest([row.id, row.epoch, kind, ...key]),
      text,
      kind,
      createdAt: this.host.now(),
      state: "pending",
    };
  }

  #attention(row, reason, nextDueAt = null, extra = {}, error, pendingWork) {
    const modelFailed = [
      "WATCH_REVIEW_UNAVAILABLE",
      "WATCH_REVIEW_LIMITED",
      "WATCH_REVIEW_INVALID",
      "WATCH_REVIEW_ROUTE_CHANGED",
      "WATCH_REVIEW_UNCERTAIN",
    ].includes(reason);
    let summary = "暂时无法完成跟进，需要你处理。";
    if (modelFailed && pendingWork) {
      summary =
        pendingWork === "analysis"
          ? (row.fact.receivedAt > row.followUp.deadlineAt
              ? "对方在截止后已回复。"
              : "对方已回复。") +
            (row.draft ? "原催信草稿已失效。" : "") +
            "暂时无法提供回复分析。"
          : "暂时无法完成跟进，未提供催信草稿。";
    }
    const outbox = this.notice(row, "attention", summary);
    if (pendingWork) outbox.pendingWork = pendingWork;
    if (modelFailed)
      outbox.modelUnavailable = modelFailureReason(
        error ?? { code: reason },
        reason === "WATCH_REVIEW_UNCERTAIN" ? "outcome_unknown" : "generation_failed",
      );
    return this.store.patch(row, {
      state: "needs_attention",
      reason,
      nextDueAt,
      draft: null,
      action: null,
      outbox,
      ...extra,
    });
  }

  async #check(job, force) {
    let pendingWork;
    const current = () => this.#current(job);
    try {
      current();
      const result = await this.service
        .reader(job.row)
        .check(this.input(job.row, force), job.signal);
      current();
      const now = this.host.now();
      const { followUp: rule } = job.row;
      const nextPoll = now + this.host.mailReconcileIntervalMs;
      const update = {
        source: result.mail,
        lastVerifiedAt: result.checkedAt ?? job.row.lastVerifiedAt ?? null,
        reason: null,
        failures: 0,
        force: false,
      };
      if (result.reply) update.fact = result.reply;
      if (result.status === "more") {
        this.store.patch(job.row, {
          ...update,
          state: "waiting",
          action: null,
          incompleteCheck: true,
          force: true,
          nextDueAt: now,
        });
        return;
      }
      if (result.status === "unverified") {
        this.#attention(job.row, result.reason ?? "WATCH_EVIDENCE_INCOMPLETE", null, {
          source: result.mail,
        });
        return;
      }
      if (result.status === "waiting") {
        this.store.patch(job.row, {
          ...update,
          state: "waiting",
          nextDueAt: Math.min(nextPoll, rule.deadlineAt),
        });
        return;
      }
      const gotReply = result.status === "replied" || result.status === "late";
      if (gotReply ? !result.reply : !verifiedAbsence(job.row, result, now))
        fail("WATCH_EVIDENCE_INCOMPLETE");

      // Keep the verified evidence before committing to any voluntary model work.
      job.row = this.store.patch(job.row, update);
      const row = job.row;
      if (!gotReply && row.draft) {
        this.store.patch(row, { state: "awaiting_user", nextDueAt: nextPoll });
        return;
      }
      if (gotReply && rule.onReply === "close_quietly" && !row.draft) {
        this.store.patch(row, { state: "completed", reason: result.status, outbox: null });
        return;
      }
      const summary = gotReply
        ? (result.status === "late" ? "对方在截止后已回复。" : "对方已回复。") +
          (row.draft ? "原催信草稿已失效。" : "")
        : "截至约定时间，尚未收到对方在原线程中的回复。";
      let outbox;
      if (gotReply ? rule.onReply === "analyze" : rule.ifNoReply !== "remind") {
        // The mailbox result is verified. Preserve the exact step if reading
        // evidence or generating the requested analysis/draft fails.
        pendingWork = gotReply ? "analysis" : "draft";
        if (!this.service.canDraft) fail("WATCH_REVIEW_UNAVAILABLE");
        const output = await generateFollowUp(this.service, job, pendingWork, current, summary);
        pendingWork = undefined;
        if (!output) return;
        current();
        // The mailbox may have changed during generation without a push.
        const latest = await this.service
          .reader(job.row)
          .check(this.input(job.row, true), job.signal);
        current();
        if (
          latest.status !== result.status ||
          latest.reply?.messageId !== result.reply?.messageId
        ) {
          this.store.patch(job.row, {
            state: "waiting",
            draft: null,
            source: latest.mail,
            fact: latest.reply ?? row.fact ?? null,
            nextDueAt: this.host.now(),
            force: true,
            usage: job.usage,
          });
          return;
        }
        if (!gotReply && !verifiedAbsence(job.row, latest, this.host.now()))
          fail("WATCH_EVIDENCE_INCOMPLETE");
        if (output.draft) {
          const awaitingApproval =
            rule.ifNoReply === "draft_for_approval" && this.service.delivery.canPreview(row);
          outbox = this.notice(
            row,
            "draft",
            summary +
              (awaitingApproval
                ? "我拟好了一封跟进邮件，你可以先修改，也可以直接确认发送。"
                : "我把跟进邮件存成了本地草稿，你可以修改或复制正文。"),
          );
          this.store.patch(job.row, {
            state: "awaiting_user",
            draft: output.draft,
            nextDueAt: this.host.now() + this.host.mailReconcileIntervalMs,
            usage: job.usage,
            source: latest.mail,
            lastVerifiedAt: latest.checkedAt,
            outbox: { ...outbox, awaitingApproval },
          });
          return;
        }
        outbox = this.notice(row, "reply", summary);
        outbox.text = escapeText(output.analysis);
        outbox.copy = { contextHash: output.contextHash, at: output.at, preview: output.preview };
      }
      this.store.patch(job.row, {
        state: "completed",
        reason: result.status,
        usage: job.usage ?? null,
        outbox: outbox ?? this.notice(row, gotReply ? "reply" : "remind", summary),
      });
    } catch (error) {
      const row = job.row;
      if (
        job.signal.aborted ||
        !this.host.running ||
        this.store.get(row.id)?.revision !== row.revision
      )
        return;
      const submitted = row.state === "processing";
      let code = Object.hasOwn(MESSAGES, error.code) ? error.code : "WATCH_SOURCE_UNAVAILABLE";
      if (submitted && !job.completed) code = "WATCH_REVIEW_UNCERTAIN";
      if (code === "WATCH_TARGET_INVALID" || code === "WATCH_ACCESS_DENIED") {
        this.store.patch(row, {
          state: "failed",
          reason: code,
          outbox: null,
          usage: job.usage ?? null,
        });
        return;
      }
      if (code === "WATCH_SOURCE_DENIED" || code === "WATCH_COMPOSIO_SETUP") {
        this.store.patch(row, {
          state: "needs_attention",
          reason: "WATCH_SOURCE_DENIED",
          nextDueAt: null,
          draft: null,
          action: null,
          outbox: null,
          usage: job.usage ?? null,
        });
        return;
      }
      const failures = (row.failures ?? 0) + 1;
      const offline = !submitted && temporaryFailure(code);
      const retry = offline && failures < 5;
      const nextAt = retry ? this.host.now() + DELAY * 2 ** (failures - 1) : null;
      if (offline && row.draft && !row.fact && !row.source.replyId && !row.restored) {
        // Keep the original sealed text and notice identity through a retry,
        // but invalidate every approval until the thread is verified again.
        this.store.patch(row, {
          state: "needs_attention",
          action: null,
          force: true,
          reason: code,
          failures,
          nextDueAt: nextAt,
        });
      } else if (retry && failures < 3 && !row.draft && this.host.now() < row.followUp.deadlineAt) {
        this.store.patch(row, {
          state: "waiting",
          failures,
          reason: code,
          nextDueAt: Math.min(nextAt, row.followUp.deadlineAt),
        });
      } else {
        this.#attention(
          row,
          code,
          nextAt,
          { failures, usage: job.usage ?? null },
          error,
          pendingWork,
        );
      }
    }
  }

  async #deliver(job) {
    const { signal } = job;
    let { row } = job;
    const { target, source } = row;
    let { outbox } = row;
    const watchId = "watch-" + digest(["follow-up", row.id]);
    const eventId = watchNoticeEventId(watchId, outbox.id);
    const current = () => {
      const live = this.store.get(row.id);
      if (
        signal.aborted ||
        !this.host.running ||
        live?.revision !== row.revision ||
        live.outbox?.id !== outbox.id ||
        live.outbox.state !== "pending" ||
        this.store.hasPending(live)
      )
        fail("WATCH_CANCELED");
      if (isSequence(row)) {
        if (!this.service.sequences.enabled) fail("WATCH_ACCESS_DENIED");
        this.service.sequences.checkTarget(row);
      } else this.service.checkAccess(row);
    };
    try {
      current();
      const group = target.kind === "group";
      const existing = group
        ? groupReceipt(this.host, target, watchId, outbox.id.slice(7), outbox.text)
        : this.host.transcripts.getEvent(target.profileId, target.sessionId, eventId);
      if (
        !group &&
        existing &&
        (!isPublishedNoticeEvent(existing) ||
          existing.content.proactiveNotice?.id !== outbox.id ||
          existing.content.proactiveNotice.watchId !== watchId ||
          existing.content.text !== outbox.text ||
          existing.occurredAt !== outbox.createdAt)
      )
        fail("WATCH_DELIVERY_UNAVAILABLE");
      if (!existing) {
        if (!outbox.copy) {
          const detail =
            outbox.kind === "attention" &&
            (recoverOnPush.has(row.reason) || Object.hasOwn(MESSAGES, row.reason))
              ? { reason: row.reason, retryScheduled: row.nextDueAt != null }
              : undefined;
          const copy = await writeNotice(this.host, row, {
            id: outbox.id,
            kind: outbox.kind,
            at: outbox.createdAt,
            fact: outbox.text,
            detail,
            signal,
            current,
            unavailable: outbox.modelUnavailable,
          });
          current();
          row = job.row = this.store.saveNoticeCopy(row, copy);
          outbox = row.outbox;
        }
        if (!isSequence(row) && outbox.kind !== "attention") {
          // A reply can arrive while wording the draft notice without a push.
          if (outbox.kind === "draft") await this.service.verifyDraft(row, signal);
          else await this.service.verifyMailbox(row, signal);
          current();
        }
        validateCopy(this.host, row, outbox.copy.at ?? outbox.createdAt, {
          ...outbox.copy,
          text: outbox.text,
        });
        if (group) return this.service.sequences.publishGroup(row, watchId);
        const id = row.action?.receipt?.messageId ?? row.fact?.messageId ?? source?.messageId;
        const href =
          !isSequence(row) &&
          gmailLink(
            "https://mail.google.com/mail/u/?authuser=" +
              encodeURIComponent(source.email) +
              "#all/" +
              id,
            id,
          );
        const sources =
          href && outbox.kind !== "attention"
            ? [
                {
                  href,
                  label:
                    outbox.kind === "sent"
                      ? "Gmail · 查看已发送邮件"
                      : row.fact
                        ? "Gmail · 查看回复"
                        : "Gmail · 查看原信",
                },
              ]
            : [];
        const cardKind = mailCards.get(outbox.kind);
        this.service.publish(target, watchId, outbox.id, outbox.createdAt, outbox.text, {
          title: row.followUp.name,
          sources,
          ...(cardKind && { cardKind }),
          watchProgress: followUpProgress(row),
        });
      }
      if (group) return this.service.sequences.publishGroup(row, watchId);
      this.store.patch(row, { outbox: { ...outbox, state: "published", eventId } });
      // Ambiguous desktop receipts are never retried. No mailbox contents are sent to the OS.
      let result = existing
        ? { state: "suppressed", reason: "chat_recovered" }
        : { state: "failed", reason: "notification_host_unavailable" };
      if (!existing && this.host.sendSystemNotice) {
        try {
          const fact =
            outbox.kind === "reply" && row.followUp.onReply === "notify" && !row.draft
              ? mailArrivalFact(row.binding, row.fact?.messageId)
              : null;
          result = await this.host.sendSystemNotice({
            noticeId: "condition-watch-" + outbox.id.slice(7),
            category: "proactive",
            coordination: {
              source: "condition_watch",
              target,
              ...(fact && { fact }),
              approval: outbox.kind === "draft",
              isCurrent: () => {
                try {
                  // Focus checks yield to the event loop. Access, a plan edit
                  // or even the draft itself may have changed since publication.
                  const saved = this.store.get(row.id);
                  if (
                    signal.aborted ||
                    !this.host.running ||
                    saved?.epoch !== row.epoch ||
                    saved.outbox?.state !== "published" ||
                    saved.outbox.id !== outbox.id ||
                    saved.outbox.eventId !== eventId
                  )
                    return false;
                  if (isSequence(saved)) this.service.sequences.checkTarget(saved);
                  else this.service.checkAccess(saved);
                  return true;
                } catch {
                  return false;
                }
              },
            },
            title: "Shoggoth",
            body: desktopBody(
              outbox.copy,
              literalText(
                this.host.products.getAgentProfile(target.profileId)?.name || "Shoggoth",
                80,
              ),
            ),
          });
        } catch (error) {
          result =
            error?.submitted === false ? { state: "failed" } : { state: "needs_verification" };
        }
      }
      try {
        this.store.recordSystemNotice(row.id, outbox.id, eventId, result);
      } catch {
        /* Diagnostics cannot invalidate a committed chat receipt or cause another submission. */
      }
    } catch (error) {
      if (
        signal.aborted ||
        !this.host.running ||
        this.store.get(row.id)?.revision !== row.revision ||
        this.store.hasPending(row)
      )
        return;
      const failures = (outbox.failures ?? 0) + 1;
      const stop =
        [
          "WATCH_TARGET_INVALID",
          "WATCH_ACCESS_DENIED",
          "WATCH_SOURCE_DENIED",
          "WATCH_REVIEW_CONTEXT_CHANGED",
        ].includes(error.code) || failures >= 5;
      this.store.patch(row, {
        outbox: {
          ...outbox,
          failures,
          nextAt: stop ? null : this.host.now() + DELAY * 2 ** (failures - 1),
          ...(stop && { state: "blocked", reason: "WATCH_DELIVERY_UNAVAILABLE" }),
        },
      });
    }
  }
}

module.exports = { FollowUpRunner };
