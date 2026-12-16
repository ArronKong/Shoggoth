"use strict";

const { randomUUID } = require("node:crypto");
const { at, digest, fail } = require("./condition-watch-protocol");
const { SLUG, mailId } = require("./composio-gmail-watch");

const RETAIN = 30 * 86_400_000;
const NATIVE_SLUG = "GMAIL_NEW_MESSAGE";
const nativeSource = (source) => source?.kind === "connector_event" && source.slug === NATIVE_SLUG;

// Only a routing hint. The receiver still checks the live grant and reads
// the bound thread. An event's payload is never review evidence.
function matchGmailSignal(row, kind, incoming) {
  const source = row.definition?.source;
  const route = row.binding;
  if (
    !route ||
    !incoming ||
    !source ||
    source.kind !== kind ||
    source.slug !== incoming.slug ||
    ((kind !== "composio_trigger" || source.slug !== SLUG) && !nativeSource(source)) ||
    !route.triggerId ||
    !route.accountId ||
    !route.userId ||
    route.triggerId !== incoming.triggerId ||
    route.accountId !== incoming.accountId ||
    route.userId !== incoming.userId
  )
    return null;
  if (nativeSource(source)) {
    if (route.provider !== "google-workspace" || route.userId !== row.target.profileId) return null;
    if (mailId(incoming.id)) return incoming.id;
    return incoming.id === undefined &&
      typeof incoming.historyId === "string" &&
      /^[1-9]\d{0,29}$/u.test(incoming.historyId)
      ? "native-history:" + incoming.historyId
      : null;
  }
  // Retain deployed event keys, including the fallback for id-less wake-ups.
  const key = incoming.id || incoming.eventId || randomUUID();
  return typeof key === "string" ? key : null;
}

// This is the existing v6 queue. Every mutation runs in the owner's writer
// transaction together with the follow-up row and step; there is no other
// worker, commit point or cursor from which to replay a business action.
class FollowUpEvents {
  constructor({ database }) {
    this.database = database;
  }

  #writer() {
    const db = this.database();
    // Older node:sqlite builds do not expose a transaction-state getter.
    if ((db.isTransaction ?? db.inTransaction) === false) fail("WATCH_UNAVAILABLE");
    return db;
  }

  signal({ id, epoch }, eventKey, now) {
    if (typeof eventKey !== "string" || !eventKey || !at(now)) fail("WATCH_INVALID");
    const db = this.#writer();
    const count = db
      .prepare(
        "SELECT count(*) AS n FROM follow_up_events WHERE follow_id=? AND epoch=? AND step_id IS NULL",
      )
      .get(id, epoch).n;
    if (count >= 32) return { added: false, backlog: true };
    const { changes } = db
      .prepare(
        "INSERT INTO follow_up_events(follow_id,epoch,event_key,received_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
      )
      .run(id, epoch, digest(eventKey), now);
    return { added: !!changes, backlog: false };
  }

  hasPending({ id, epoch }) {
    return !!this.database()
      .prepare(
        "SELECT 1 FROM follow_up_events WHERE follow_id=? AND epoch=? AND step_id IS NULL LIMIT 1",
      )
      .get(id, epoch);
  }

  claim({ id, epoch, version }, stepId) {
    const db = this.#writer();
    if (
      !db
        .prepare(`SELECT 1 FROM follow_up_steps s JOIN follow_ups f ON f.id=s.follow_id
      WHERE s.id=? AND s.follow_id=? AND s.epoch=? AND s.version=? AND s.kind='check' AND s.finished_at IS NULL
        AND f.state IN ('waiting','needs_attention','awaiting_user')
        AND json_extract(f.data,'$.epoch')=s.epoch AND json_extract(f.data,'$.version')=s.version`)
        .get(stepId, id, epoch, version)
    )
      fail("WATCH_CONFLICT");
    return db
      .prepare(
        "UPDATE follow_up_events SET step_id=? WHERE follow_id=? AND epoch=? AND step_id IS NULL",
      )
      .run(stepId, id, epoch).changes;
  }

  discard({ id }) {
    return this.#writer()
      .prepare("DELETE FROM follow_up_events WHERE follow_id=? AND step_id IS NULL")
      .run(id).changes;
  }

  trim(id, now) {
    const db = this.#writer();
    if (id === null)
      return db
        .prepare("DELETE FROM follow_up_events WHERE step_id IS NOT NULL AND received_at<?")
        .run(now - RETAIN).changes;
    return db
      .prepare(
        "DELETE FROM follow_up_events WHERE follow_id=? AND step_id IS NOT NULL AND (received_at<? OR (epoch,event_key) IN " +
          "(SELECT epoch,event_key FROM follow_up_events WHERE follow_id=? AND step_id IS NOT NULL ORDER BY received_at DESC LIMIT -1 OFFSET 2000))",
      )
      .run(id, now - RETAIN, id).changes;
  }
}

module.exports = { FollowUpEvents, matchGmailSignal, nativeSource, NATIVE_SLUG };
