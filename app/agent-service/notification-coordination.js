"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { transaction } = require("./inspiration-database");
const { notificationRollout } = require("./notification-policy");

// The same horizon as the native sender's original notice-id cache. Never
// extend a fact's lifetime merely because a duplicate was suppressed.
const RETENTION = 7 * 86_400_000;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const token = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 1024 &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
  !/[\u0000-\u001f\u007f]/u.test(value) &&
  value.trim() === value;

// A single local board and its native Main conversations address the same
// signed-in desktop user. A custom rule, target or additional selected item
// is a separate mandate even when its text is identical.
// Keep the original rule identity for v7 notices still in flight.
const defaultHeartbeatRules = new Set(
  Object.values(require("./data/heartbeat-v7.json")).map((lines) => lines.join("\n")),
);
function optionalHeartbeatEnabled() {
  return process.env.SHOGGOTH_OPTIONAL_NOTICE_COORDINATION !== "0";
}
function optionalHeartbeatFact(occurrence, { beforeReview = false } = {}) {
  const config = occurrence?.config,
    check = occurrence?.heartbeat;
  if (
    !optionalHeartbeatEnabled() ||
    config?.kind !== "heartbeat" ||
    config.target?.mode !== "dedicated" ||
    config.scopes?.inspiration !== false ||
    config.scopes.runIds?.length !== 0 ||
    config.checklist?.length !== 0 ||
    !defaultHeartbeatRules.has(check?.content) ||
    check.web?.length !== 0 ||
    occurrence.candidates?.length !== 1 ||
    occurrence.response?.reason === "additional_progress"
  )
    return null;
  const [candidate] = occurrence.candidates;
  const evidence = candidate?.evidence?.[0],
    status = evidence?.inspiration,
    failure = status?.failure;
  if (
    candidate?.id !== "heartbeat-document" ||
    candidate.reason !== "heartbeat_document" ||
    candidate.evidence?.length !== 1 ||
    evidence?.documentRevision !== check.revision ||
    status?.state !== "complete" ||
    status.checked !== status.total ||
    !failure ||
    !/^[a-f0-9]{64}$/u.test(failure.version) ||
    !/^heartbeat-[a-f0-9]{64}$/u.test(failure.owner)
  )
    return null;
  if (
    !beforeReview &&
    (!occurrence.runId ||
      occurrence.response?.outcome !== "notice" ||
      status.statusOnlyRunId !== occurrence.runId ||
      occurrence.response.runId !== occurrence.runId)
  )
    return null;
  return {
    key: digest([
      "optional-heartbeat-v1",
      process.getuid?.() ?? null,
      "local-native-main",
      failure.version,
    ]),
    owner: failure.owner,
  };
}

// Service-owned, verified metadata only. In particular a PR URL or title in a
// model response does not establish a repository, head revision, or authority.
function pullRequestFact({ accountId, repository, number, sha, change }) {
  if (
    !token(accountId) ||
    !token(repository) ||
    !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/iu.test(repository) ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    !token(sha) ||
    !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/iu.test(sha) ||
    !token(change)
  )
    return null;
  return {
    accountId,
    resource: `github.com/${repository.toLowerCase()}/pull/${number}`,
    version: sha.toLowerCase(),
    change,
  };
}

// Only a single revalidated failed run is shared by heartbeat and a
// background report. Never infer identity from the title or generated text.
function failedRunFact(run, profileId, item) {
  if (
    !run ||
    run.profileId !== profileId ||
    !token(run.id) ||
    !["failed", "interrupted"].includes(run.status) ||
    !Number.isSafeInteger(run.eventSeq) ||
    run.eventSeq < 0
  )
    return null;
  const version = require("./proactive-service-protocol").digest([
    run.id,
    run.status,
    run.eventSeq,
    null,
    null,
  ]);
  if (
    item &&
    (item.runId !== run.id ||
      item.reason !== "execution_failed" ||
      item.requestId ||
      item.eventKey !== `run:${run.id}:execution_failed` ||
      item.evidenceVersion !== version)
  )
    return null;
  return {
    accountId: digest([profileId, run.runtimeAccountId ?? null]),
    resource: "run:" + run.id,
    version,
    change: run.status,
  };
}

// Only an individually verified arrival may be shared. An analysis, a
// digest of several messages or a pending decision has different meaning.
function mailArrivalFact(binding, messageId) {
  if (
    !binding ||
    ![binding.accountId, binding.userId, binding.scope].every(token) ||
    typeof messageId !== "string" ||
    !/^[0-9a-f]{1,64}$/iu.test(messageId)
  )
    return null;
  return {
    accountId: digest([
      binding.provider ?? "composio",
      binding.accountId,
      binding.userId,
      binding.scope,
    ]),
    resource: "gmail:" + messageId,
    version: messageId,
    change: "received",
  };
}

function destination(target) {
  if (!token(target?.profileId)) return null;
  const base = [target.kind, target.profileId];
  if (target.kind === "chat" && token(target.sessionId) && token(target.sessionKey))
    return [...base, target.sessionId, target.sessionKey];
  if (target.kind === "group" && [target.ownerScope, target.groupId, target.memberId].every(token))
    return [...base, target.ownerScope, target.groupId, target.memberId];
  if (target.kind === "run" && token(target.runId)) return [...base, target.runId];
  return null;
}

function identity(input) {
  const { source, target, fact, userId, visibility, repeat, approval } = input.coordination;
  const scope = destination(target);
  if (
    !scope ||
    (userId !== undefined && !token(userId)) ||
    (visibility !== undefined && !token(visibility))
  )
    return null;
  // A Service database belongs to one local user. Account and group membership
  // are additional visibility boundaries, not substitutes for that user.
  const owner = [process.getuid?.() ?? null, userId ?? null, visibility ?? null, scope];
  const valid = fact && [fact.accountId, fact.resource, fact.version, fact.change].every(token);
  const event = valid
    ? digest(["fact-v1", owner, fact.accountId, fact.resource, fact.version, fact.change])
    : null;
  const occurrence = token(input.noticeId) ? input.noticeId : randomUUID();
  return {
    receipt: digest(["native-v1", owner, event, source, occurrence]),
    fact: repeat || approval ? null : event,
  };
}

// Use the existing single-writer ProactiveStore connection. No version change,
// meta cursor, or alteration to older occurrence / notice DTOs. A closed or
// unavailable store cannot block business publications or disable the OS gate.
const ready = new WeakSet();
function database(store) {
  const db = store?.db;
  if (!db || store.poisoned || !store.lease) return null;
  if (!ready.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS native_notification_history (
      receipt TEXT PRIMARY KEY, fact TEXT, source TEXT NOT NULL, mode TEXT NOT NULL,
      submitted INTEGER NOT NULL, proposed INTEGER NOT NULL, observed_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS native_notification_facts ON native_notification_history(fact,observed_at);
      CREATE INDEX IF NOT EXISTS native_notification_age ON native_notification_history(observed_at)`);
    ready.add(db);
  }
  return db;
}

function compare(db, key, mode, now) {
  const since = now - RETENTION;
  const prior = db
    .prepare(`SELECT submitted, mode FROM native_notification_history
    WHERE receipt=? AND observed_at BETWEEN ? AND ?`)
    .get(key.receipt, since, now);
  // Switching temporarily to shadow must never erase an enabled receipt.
  if (mode === "shadow" && prior?.mode === "enabled")
    return { submit: !!prior.submitted, keepPrior: true };
  if (mode === "enabled" && prior?.mode === "enabled")
    return { replay: true, submit: !!prior.submitted };
  if (!key.fact) return { submit: true };
  // Shadow rows describe a simulation. They must never suppress real traffic.
  const duplicate = db
    .prepare(`SELECT 1 FROM native_notification_history
    WHERE fact=? AND observed_at BETWEEN ? AND ? AND
    ((mode='enabled' AND submitted=1) OR (?='shadow' AND mode='shadow' AND proposed=1)) LIMIT 1`)
    .get(key.fact, since, now, mode);
  return { submit: !duplicate };
}

function remember(db, key, source, mode, submitted, proposed, now) {
  transaction(db, () => {
    db.prepare("DELETE FROM native_notification_history WHERE observed_at<?").run(now - RETENTION);
    db.prepare(`INSERT OR REPLACE INTO native_notification_history
      (receipt,fact,source,mode,submitted,proposed,observed_at) VALUES(?,?,?,?,?,?,?)`).run(
      key.receipt,
      key.fact,
      source,
      mode,
      Number(submitted),
      Number(proposed),
      now,
    );
    db.exec(`DELETE FROM native_notification_history WHERE rowid IN
      (SELECT rowid FROM native_notification_history ORDER BY observed_at DESC,rowid DESC LIMIT -1 OFFSET 8192)`);
  });
}

function createNotificationCoordinator({ getStore, enabledSources, onComparison } = {}) {
  const rollout = notificationRollout(enabledSources);
  return (input, now, show) => {
    const info = input.coordination;
    const source = info?.source;
    const mode = rollout(source, input.category);
    const existing = !info?.introduced;
    const legacy = () =>
      existing ? show() : { state: "suppressed", reason: "coordination_shadow" };
    if (!mode) return legacy();
    let key, db, proposal;
    try {
      key = identity(input);
      db = key && database(getStore?.());
      if (db) proposal = compare(db, key, mode, now);
    } catch {
      return legacy();
    }
    if (!proposal) return legacy();
    if (proposal.replay)
      return proposal.submit
        ? { state: "submitted" }
        : { state: "suppressed", reason: "duplicate_fact" };
    const submit = mode === "shadow" ? existing : proposal.submit;
    // No suspension between comparison and submission on the Service writer.
    // A thrown native submission must never enter the known-submitted set.
    const receipt = submit
      ? show()
      : {
          state: "suppressed",
          reason: existing || mode === "enabled" ? "duplicate_fact" : "coordination_shadow",
        };
    try {
      if (!proposal.keepPrior) remember(db, key, source, mode, submit, proposal.submit, now);
    } catch {
      /* never replay a submitted notice */
    }
    try {
      onComparison?.({ source, mode, existing, proposed: proposal.submit, submitted: submit });
    } catch {
      /* diagnostic only */
    }
    return receipt;
  };
}

function nativeNoticeKey(input) {
  if (!input.noticeId) return null;
  return input.coordination ? identity(input)?.receipt : input.noticeId;
}

// The single-instance desktop owns Electron navigation and presentation for
// Cron completions. Reserve only its verified occurrence here, never a PR
// fact or a business delivery. A claim is not proof that the OS displayed it.
function claimDesktopCron({ store, receipt, enabledSources, now = Date.now() }) {
  if (typeof receipt !== "string" || !/^[a-f0-9]{64}$/u.test(receipt)) return { accepted: false };
  const mode = notificationRollout(enabledSources)("cron", "cron");
  const key = { receipt: digest(["desktop-cron-v1", receipt]), fact: null };
  try {
    const db = database(store);
    if (db) {
      const prior = db
        .prepare(
          "SELECT mode FROM native_notification_history WHERE receipt=? AND observed_at BETWEEN ? AND ?",
        )
        .get(key.receipt, now - RETENTION, now);
      if (mode === "enabled" && prior?.mode === "enabled") return { accepted: false };
      if (prior?.mode !== "enabled")
        remember(db, key, "cron", mode, false, !prior || mode === "enabled", now);
    }
  } catch {
    /* old/closed writer: the desktop still gates one submission locally */
  }
  return { accepted: true };
}

module.exports = {
  createNotificationCoordinator,
  nativeNoticeKey,
  claimDesktopCron,
  pullRequestFact,
  failedRunFact,
  mailArrivalFact,
  optionalHeartbeatEnabled,
  optionalHeartbeatFact,
  RETENTION,
};
