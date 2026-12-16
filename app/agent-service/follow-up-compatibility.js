"use strict";

// Offline compatibility export, never an in-place downgrade. Only compatible
// definitions and original destinations cross over, and none is executable
// without a new preview. The complete v6 backup remains authoritative.
const fs = require("node:fs");
const path = require("node:path");
const { ConditionWatchStore, WATCH_DB, WATCH_LOCK } = require("./condition-watch-store");
const { fail, normalizeDefinition, isWatchId } = require("./condition-watch-protocol");
const { openDatabase, transaction } = require("./inspiration-database");
const { acquirePrivateWriterLease } = require("./private-writer-lease");
const { validateDirectoryStat, statIfExists, fsyncPrivateParent } = require("./private-file");

const legacy = new Set([
  "public_json",
  "public_html",
  "product_offer",
  "feed",
  "directory",
  "log_file",
  "heartbeat_file",
  "connector_event",
  "composio_trigger",
]);
function child(parent, file) {
  return file !== parent && file.startsWith(parent + path.sep);
}

async function exportCompatibleWatches({ source, destination, trustedRoot }) {
  if (
    ![source, destination, trustedRoot].every(
      (p) => typeof p === "string" && path.isAbsolute(p) && path.resolve(p) === p,
    ) ||
    !child(trustedRoot, source) ||
    !child(trustedRoot, destination) ||
    child(source, destination) ||
    child(destination, source) ||
    statIfExists(fs, destination)
  )
    fail("WATCH_INVALID");
  for (const dir of [trustedRoot, source, path.dirname(destination)]) {
    if (fs.realpathSync(dir) !== dir) fail("WATCH_SOURCE_DENIED");
    validateDirectoryStat(fs.lstatSync(dir), dir);
  }
  const lease = acquirePrivateWriterLease({ lockPath: path.join(source, WATCH_LOCK), trustedRoot });
  let db, temporary;
  try {
    const file = path.join(source, WATCH_DB);
    // A stale live journal must be reconciled by the owning Service before
    // export. An immutable reader would otherwise silently skip WAL pages.
    if (["-wal", "-journal"].some((suffix) => statIfExists(fs, file + suffix)?.size))
      fail("WATCH_CONFLICT");
    db = openDatabase(file, { readOnly: true, immutable: true });
    if (
      db.prepare("PRAGMA user_version").get().user_version !== 6 ||
      db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()
    )
      fail("WATCH_UNAVAILABLE");
    const rows = db.prepare("SELECT id,data FROM watches ORDER BY id LIMIT 129").all();
    if (rows.length > 128) fail("WATCH_CAPACITY");
    const followUps = db.prepare("SELECT count(*) AS n FROM follow_ups").get().n;
    temporary = fs.mkdtempSync(path.join(path.dirname(destination), ".watch-export-"));
    const paths = { trustedRoot, stateDir: temporary };
    const store = new ConditionWatchStore({ paths, upgradeFollowUps: false }).open();
    let kept = 0;
    try {
      transaction(store.db, () => {
        for (const row of rows) {
          const { id, definition, target } = JSON.parse(row.data);
          if (!isWatchId(id) || row.id !== id) fail("WATCH_UNAVAILABLE");
          if (!legacy.has(definition.source.kind) || definition.source.compareHistory) continue;
          const fresh = store.create(id, normalizeDefinition(definition), target);
          if (fresh.id !== id) fail("WATCH_CONFLICT");
          store.setEnabled(fresh, false);
          kept++;
        }
      });
    } finally {
      store.close();
    }
    const check = new ConditionWatchStore({ paths, upgradeFollowUps: false }).open();
    try {
      if (
        check.hasFollowUps ||
        check.db.prepare("PRAGMA user_version").get().user_version !== 5 ||
        check.db
          .prepare("SELECT count(*) AS n FROM watches WHERE state='paused' AND next_at IS NULL")
          .get().n !== kept
      )
        fail("WATCH_UNAVAILABLE");
    } finally {
      check.close();
    }
    if (statIfExists(fs, destination)) fail("WATCH_CONFLICT");
    fs.renameSync(temporary, destination);
    temporary = null;
    fsyncPrivateParent(path.dirname(destination));
    return { kept, excluded: rows.length - kept, followUps };
  } finally {
    try {
      db?.close();
    } finally {
      lease.release();
      if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
    }
  }
}

module.exports = { exportCompatibleWatches };
