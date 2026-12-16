"use strict";

const { randomUUID } = require("node:crypto");
const { digest, fail, fields } = require("./condition-watch-protocol");
const { serviceError } = require("./security");
const { mailId } = require("./composio-gmail-watch");
const { readDraft } = require("./follow-up-model");

const TTL = 24 * 60 * 60 * 1000;
const stale = () => {
  throw serviceError("APPROVAL_STALE", "此确认已失效，请重新核对");
};
const hex = (value) => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
const forApproval = (row) => row.followUp.ifNoReply === "draft_for_approval";

// A slow provider cannot hold the writer lease at shutdown. A late continuation
// must still pass the synchronous pre-dispatch guard before it can claim a row.
async function bounded(signal, work) {
  signal.throwIfAborted();
  let abort;
  const stopped = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([stopped, work()]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

class FollowUpDelivery {
  #generation = randomUUID();
  #jobs = new Map();

  constructor(service, sender) {
    this.service = service;
    this.sender = sender;
    this.host = service.host;
    this.store = service.store;
  }

  get enabled() {
    return (
      this.service.enabled &&
      (this.service.stage === "C" || (this.service.stage === "B" && !!this.sender?.permissions)) &&
      typeof this.sender?.capability === "function" &&
      typeof this.sender.prepare === "function"
    );
  }

  canPreview(row) {
    if (!this.enabled || row.restored) return false;
    if (!this.sender.permissions) return true;
    const grant = this.sender.permissions.current(
      row.target.profileId,
      row.followUp.account,
      row.binding?.scope,
    );
    return !!grant && row.sendGrant === grant.grant && grant.email === row.source.email;
  }

  async capability(target, rule, binding, mail, signal) {
    if (rule.ifNoReply !== "draft_for_approval") return null;
    if (!this.enabled) fail("WATCH_SEND_UNAVAILABLE");
    if (rule.recipient?.toLowerCase() !== mail.recipient) fail("WATCH_SOURCE_DENIED");
    const result = await this.sender.capability(
      { profileId: target.profileId, account: rule.account, binding, mail },
      signal,
    );
    if (!hex(result)) fail("WATCH_SEND_UNAVAILABLE");
    return result;
  }

  resume() {
    // Retain drafts after a restart, never a button from a previous process.
    this.#generation = randomUUID();
    for (const row of this.store.list({ activeOnly: true })) {
      if (
        row.action?.state !== "uncertain" ||
        row.reason !== "SEND_UNCERTAIN" ||
        row.outbox ||
        !row.binding ||
        row.restored ||
        row.state !== "needs_attention" ||
        !forApproval(row)
      )
        continue;
      this.store.patch(row, { outbox: this.#notice(row, false) });
    }
  }

  abort(id) {
    this.#jobs.get(id)?.controller.abort();
  }

  abortProfile(profileId) {
    for (const job of this.#jobs.values()) if (job.profileId === profileId) job.controller.abort();
  }

  async close() {
    for (const job of this.#jobs.values()) job.controller.abort();
    await Promise.allSettled([...this.#jobs.values()].map((job) => job.promise));
  }

  #hash(row, action) {
    return digest([
      this.#generation,
      row.id,
      row.epoch,
      row.version,
      row.target,
      row.source.envelope,
      row.sendFingerprint,
      row.draft.version,
      row.draft.digest,
      action.id,
      action.expiresAt,
    ]);
  }

  #valid(row) {
    const { action } = row;
    const now = this.host.now();
    return (
      action?.state === "preview" &&
      action.expiresAt > now &&
      action.expiresAt <= now + TTL &&
      action.hash === this.#hash(row, action)
    );
  }

  // Renew only on an explicit detail read. Old buttons lose their revision
  // and action ID, including after an edit or a change of process generation.
  async review(row, draft) {
    if (
      !forApproval(row) ||
      !this.canPreview(row) ||
      !hex(row.sendFingerprint) ||
      /\p{Bidi_Control}/u.test(draft.body)
    )
      return row;
    const signal = AbortSignal.timeout(10_000);
    const fingerprint = await bounded(signal, () =>
      this.capability(row.target, row.followUp, row.binding, row.source, signal),
    );
    this.service.checkAccess(row);
    if (fingerprint !== row.sendFingerprint) fail("WATCH_SOURCE_DENIED");
    if (this.store.get(row.id)?.revision !== row.revision || this.store.hasPending(row)) stale();
    if (this.#valid(row)) return row;
    const expiresAt = this.sender.permissions?.current(
      row.target.profileId,
      row.followUp.account,
      row.binding.scope,
    )?.expiresAt;
    const action = {
      id: "action-" + digest(randomUUID()),
      state: "preview",
      expiresAt: Math.min(this.host.now() + TTL, expiresAt ?? Infinity),
    };
    action.hash = this.#hash(row, action);
    return this.store.patch(row, { action });
  }

  metadata(row) {
    if (!forApproval(row) || !hex(row.sendFingerprint)) return {};
    if (row.reason === "SEND_UNCERTAIN") {
      try {
        this.#receiptRow(row);
        return { canReconcile: true };
      } catch {
        return {};
      } // Keep the unresolved receipt visible even without its grant.
    }
    if (!this.canPreview(row)) return {};
    if (row.state !== "awaiting_user" || !row.draft || !this.#valid(row)) return {};
    return {
      sendReview: {
        actionId: row.action.id,
        expiresAt: row.action.expiresAt,
        threadId: row.source.threadId,
        messageId: row.source.messageId,
      },
    };
  }

  #receiptRow(row) {
    const scope = row.binding?.scope ?? row.restoredScope;
    const proof = row.action?.proof;
    if (
      !["needs_attention", "paused"].includes(row.state) ||
      row.reason !== "SEND_UNCERTAIN" ||
      row.action?.state !== "uncertain" ||
      !fields(proof, ["nonce", "content", "tag"]) ||
      !Object.values(proof).every(hex) ||
      !hex(scope) ||
      scope !== row.source.scope ||
      (row.restored && scope !== row.restoredScope) ||
      typeof this.sender?.verify !== "function"
    )
      fail("WATCH_ACCESS_DENIED");
    const binding = this.sender.receiptBinding
      ? this.sender.receiptBinding({
          ...this.#input(row),
          proof,
          messageId: row.action.messageId ?? null,
        })
      : row.binding;
    if (binding?.scope !== scope) fail("WATCH_SOURCE_DENIED");
    const view = { ...row, binding };
    this.service.checkAccess(view);
    return view;
  }

  async handle(method, row, args, desktop) {
    const reconcile = method === "followUp.reconcile";
    if (
      !forApproval(row) ||
      !desktop ||
      !hex(row.sendFingerprint) ||
      (!reconcile && (method !== "followUp.approve" || !this.canPreview(row)))
    )
      fail("WATCH_ACCESS_DENIED");
    if (args.sessionKey !== "agent:" + args.agentId + ":" + row.target.sessionKey)
      fail("WATCH_ACCESS_DENIED");
    if (args.expectedRevision !== row.revision || this.#jobs.has(row.id)) stale();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(80_000)]);
    const generation = this.host.generation;
    const current = (snapshot) => {
      signal.throwIfAborted();
      desktop.assertCurrent();
      if (
        !this.host.running ||
        generation !== this.host.generation ||
        this.store.get(row.id)?.revision !== snapshot.revision
      )
        stale();
      if (reconcile) return this.#receiptRow(snapshot);
      if (!this.canPreview(snapshot)) stale();
      this.service.checkAccess(snapshot);
    };
    const job = { controller, profileId: row.target.profileId };
    this.#jobs.set(row.id, job);
    job.promise = Promise.resolve()
      .then(async () => {
        if (!reconcile) return this.#approve(row, args, current, signal, desktop);
        const view = current(row);
        const receipt = await this.#verify(view, row.action.messageId ?? null, signal);
        current(row);
        if (!receipt) return row;
        return this.#finish(
          row,
          receipt,
          receipt.messageId,
          this.enabled && !!row.binding && !row.restored,
        );
      })
      .finally(() => this.#jobs.delete(row.id));
    return job.promise;
  }

  #input(row) {
    return {
      profileId: row.target.profileId,
      account: row.followUp.account,
      binding: row.binding,
      mail: row.source,
      actionId: row.action.id,
      fingerprint: row.sendFingerprint,
      receiptGrant: row.sendGrant,
      ack: row.action.ack,
      submittedAt: row.action.submittedAt,
    };
  }

  async #verify(row, messageId, signal) {
    try {
      const result = await bounded(signal, () =>
        this.sender.verify({ ...this.#input(row), proof: row.action.proof, messageId }, signal),
      );
      if (
        mailId(result?.messageId) &&
        result.messageId !== row.source.messageId &&
        result.threadId === row.source.threadId &&
        (!messageId || messageId === result.messageId)
      )
        return { messageId: result.messageId, threadId: result.threadId };
    } catch {
      /* a failed read is not evidence of a failed send */
    }
    return null;
  }

  #notice(row, sent) {
    return this.service.runner.notice(
      row,
      sent ? "sent" : "uncertain",
      sent
        ? "已按你的确认回复原邮件，已核对发件记录。"
        : "暂时无法确认邮件是否已发出。请核对已发送邮件，系统不会自动重发。",
    );
  }

  #finish(row, receipt, messageId, publish = true) {
    const action = { ...row.action, state: receipt ? "sent" : "uncertain", messageId, receipt };
    const result = this.store.patch(row, {
      state: receipt ? "completed" : "needs_attention",
      reason: receipt ? "sent" : "SEND_UNCERTAIN",
      action,
      draft: null,
      nextDueAt: null,
      outbox: publish ? this.#notice(row, !!receipt) : null,
    });
    if (publish) this.host.wake();
    return result;
  }

  async #approve(row, args, current, signal, desktop) {
    const { draft, action } = row;
    const check = () => {
      current(row);
      if (
        row.state !== "awaiting_user" ||
        !draft ||
        !this.#valid(row) ||
        action.id !== args.actionId ||
        draft.digest !== args.digest ||
        draft.version !== args.draftVersion ||
        row.fact ||
        row.source.replyId ||
        this.store.hasPending(row)
      )
        stale();
    };
    check();
    const { body } = await bounded(signal, () => readDraft(this.service.draftCrypto, row));
    check();
    if (
      !this.host.sanitize(body) ||
      this.host.projectText(row.target, body) !== body ||
      /\p{Bidi_Control}/u.test(body)
    )
      fail("WATCH_SOURCE_DENIED");
    const prepared = await bounded(signal, () =>
      this.sender.prepare({ ...this.#input(row), body }, signal),
    );
    check();
    const { proof } = prepared;
    if (!fields(proof, ["nonce", "content", "tag"]) || !Object.values(proof).every(hex))
      fail("WATCH_SEND_UNAVAILABLE");
    let claimed = null,
      messageId = null,
      receipt = null;
    const beforeDispatch = async () => {
      check();
      if (this.sender.permissions) {
        const email = await bounded(signal, () =>
          this.host.composio.verifyGmailSendScope(
            row.target.profileId,
            row.followUp.account,
            row.binding.scope,
          ),
        );
        if (email !== row.source.email) stale();
        check();
      }
      const lastVerifiedAt = await this.service.verifyDraft(row, signal);
      check();
      await desktop.checkApproval(true);
      check();
      // This synchronous transaction consumes both the preview and operation.
      // There are no network reads between it and the one transport write.
      claimed = this.store.patch(
        row,
        {
          state: "executing",
          reason: null,
          outbox: null,
          lastVerifiedAt,
          action: { ...action, state: "submitting", submittedAt: this.host.now(), proof },
        },
        "approve:" + args.operationId,
        args,
      );
      return claimed.action.submittedAt;
    };
    const acknowledge = (id, ack) => {
      if (!claimed || signal.aborted || !this.host.running) stale();
      claimed = this.store.acknowledgeSubmission(claimed, id, ack);
      messageId = id;
    };
    try {
      const response = await bounded(signal, () =>
        prepared.submit(signal, beforeDispatch, acknowledge),
      );
      if (!claimed) stale();
      current(claimed);
      if (
        mailId(response) &&
        response !== row.source.messageId &&
        (!messageId || messageId === response)
      ) {
        messageId = response;
        receipt = await this.#verify(claimed, messageId, signal);
        current(claimed);
      }
    } catch (error) {
      if (!claimed) throw error;
      receipt = null;
    }
    // Losing the caller after submission must leave a durable outcome. Never
    // resurrect a revoked/deleted profile or substitute a newly bound mailbox.
    if (this.store.get(row.id)?.revision !== claimed.revision) stale();
    const done = this.#finish(claimed, receipt, messageId);
    current(done);
    return done;
  }
}

module.exports = { FollowUpDelivery };
