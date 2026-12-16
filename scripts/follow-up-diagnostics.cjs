"use strict";

// Explicit offline snapshots only. No discovery of a running profile, writes,
// service startup, message reads, decryptions or network calls.
const fs = require("node:fs");
const path = require("node:path");
const { openDatabase } = require("../app/agent-service/inspiration-database");
const { WATCH_DB, WATCH_LOCK } = require("../app/agent-service/condition-watch-store");
const { statIfExists } = require("../app/agent-service/private-file");

function summarize(file, now = Date.now()) {
  if (
    typeof file !== "string" ||
    !path.isAbsolute(file) ||
    path.basename(file) !== WATCH_DB ||
    fs.realpathSync(file) !== file ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    [
      path.join(path.dirname(file), WATCH_LOCK),
      file + "-wal",
      file + "-shm",
      file + "-journal",
    ].some((entry) => statIfExists(fs, entry))
  )
    throw Error("OFFLINE_SNAPSHOT_REQUIRED");
  const db = openDatabase(file, { readOnly: true, immutable: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
    if (db.prepare("PRAGMA user_version").get().user_version !== 6)
      throw Error("UNSUPPORTED_SNAPSHOT");
    const since = now - 30 * 86_400_000;
    const hasSystem = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='follow_up_system_notices'")
      .get();
    // Old v6 snapshots and crashes between submission and recording have
    // no OS proof. Neither counts as a failed delivery or a successful one.
    const notices = db
      .prepare(`SELECT count(*) AS chats,
      count(*) FILTER(WHERE n.state='submitted') AS submitted,
      count(*) FILTER(WHERE n.state='suppressed') AS suppressed,
      count(*) FILTER(WHERE n.state='failed') AS failed,
      count(*) FILTER(WHERE n.state='needs_verification') AS uncertain,
      count(*) FILTER(WHERE n.state IS NULL) AS unrecorded,
      count(*) FILTER(WHERE n.state='suppressed' AND n.reason='duplicate_fact') AS duplicatesPrevented,
      count(*) FILTER(WHERE n.state='suppressed' AND n.reason='foreground') AS foreground,
      count(*) FILTER(WHERE n.state='suppressed' AND n.reason='quiet_hours') AS quietHours,
      count(*) FILTER(WHERE n.state='suppressed' AND n.reason='notifications_disabled') AS disabled,
      count(*) FILTER(WHERE n.state='suppressed' AND n.reason='source_or_monitor_changed') AS stale,
      count(*) FILTER(WHERE n.state='suppressed' AND n.reason='chat_recovered') AS recovered
      FROM follow_up_outbox o LEFT JOIN ${
        hasSystem
          ? "follow_up_system_notices"
          : "(SELECT NULL AS notice_id,NULL AS state,NULL AS reason)"
      } n ON n.notice_id=o.id
      WHERE o.published_at BETWEEN ? AND ?`)
      .get(since, now);
    // Count budget reservations separately from the measured token totals.
    // A timeout or missing provider usage must not be reported as zero cost.
    const model = db
      .prepare(`SELECT count(*) AS reservations,
      count(*) FILTER(WHERE input_tokens IS NULL OR output_tokens IS NULL) AS incompleteUsage,
      sum(input_tokens) AS reportedInputTokens, sum(output_tokens) AS reportedOutputTokens
      FROM review_attempts r JOIN follow_ups f ON f.id=r.watch_id AND f.profile_id=r.profile_id
      WHERE r.started_at BETWEEN ? AND ?`)
      .get(since, now);
    return { retainedDays: 30, notices: { ...notices }, model: { ...model } };
  } finally {
    db.close();
  }
}

module.exports = { summarize };
if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error();
    console.log(JSON.stringify(summarize(process.argv[2])));
  } catch {
    console.error("请指定已关闭且完整的 v6 守望库副本绝对路径。");
    process.exitCode = 1;
  }
}
