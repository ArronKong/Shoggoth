"use strict";

const WINDOW_MS = 30 * 86_400_000;

// One short integer replaces a full task id on every sample. Keep exact
// millisecond boundaries: daily buckets cannot expire a partial day correctly.
// mode 0 online, 1 recovery, 2 count only, 3 closed user wait (at = end).
function install(db, followUps) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tracking_usage_owners(
      owner INTEGER PRIMARY KEY, task_id TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS tracking_usage_samples(
      owner INTEGER NOT NULL REFERENCES tracking_usage_owners(owner) ON DELETE CASCADE,
      at INTEGER NOT NULL, mode INTEGER NOT NULL CHECK(mode BETWEEN 0 AND 3),
      ms INTEGER NOT NULL CHECK(ms>=0), checks INTEGER NOT NULL CHECK(checks>=0),
      occurrences INTEGER NOT NULL CHECK(occurrences>0),
      PRIMARY KEY(owner,at,mode,ms)) WITHOUT ROWID, STRICT;
    CREATE TRIGGER IF NOT EXISTS tracking_usage_watch_deleted AFTER DELETE ON watches
    BEGIN DELETE FROM tracking_usage_owners WHERE task_id=OLD.id; END;
    ${
      followUps
        ? `CREATE TRIGGER IF NOT EXISTS tracking_usage_follow_deleted AFTER DELETE ON follow_ups
    BEGIN DELETE FROM tracking_usage_owners WHERE task_id=OLD.id; END;`
        : ""
    }
  `);

  // BEFORE runs while tracking_read_modes is still present. During an FK
  // cascade SQLite has already removed the parent; never recreate its owner.
  function capture(table, parent, id, condition, at, mode, ms, checks) {
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS archive_${table} BEFORE DELETE ON main.${table}
      WHEN ${condition} AND EXISTS(SELECT 1 FROM ${parent} WHERE id=${id})
      BEGIN
        INSERT OR IGNORE INTO tracking_usage_owners(task_id) VALUES(${id});
        INSERT INTO tracking_usage_samples(owner,at,mode,ms,checks,occurrences)
          SELECT owner,${at},${mode},${ms},${checks},1
          FROM tracking_usage_owners WHERE task_id=${id}
          ON CONFLICT(owner,at,mode,ms) DO UPDATE SET
            checks=checks+excluded.checks, occurrences=occurrences+1;
      END`);
  }
  const origin = "(SELECT recovery FROM tracking_read_modes WHERE id=OLD.id)";
  const finish = "json_extract(OLD.data,'$.finishedAt')";
  const timed = `OLD.state NOT IN ('interrupted','canceled') AND typeof(${finish})='integer' AND ${finish}>=OLD.created_at`;
  capture(
    "checks",
    "watches",
    "OLD.watch_id",
    "OLD.state!='reading'",
    "OLD.created_at",
    `coalesce(CASE WHEN ${timed} THEN ${origin} END,2)`,
    `CASE WHEN ${timed} THEN ${finish}-OLD.created_at ELSE 0 END`,
    "CASE WHEN json_extract(OLD.data,'$.additionalReads')=1 THEN 2 ELSE 1 END",
  );
  if (!followUps) return;
  capture(
    "follow_up_steps",
    "follow_ups",
    "OLD.follow_id",
    "OLD.kind='check' AND OLD.finished_at IS NOT NULL",
    "OLD.started_at",
    `coalesce(CASE WHEN OLD.outcome NOT IN ('interrupted','canceled','paused')
      AND OLD.finished_at>=OLD.started_at THEN ${origin} END,2)`,
    "max(0,OLD.finished_at-OLD.started_at)",
    "1",
  );
  capture(
    "tracking_user_waits",
    "follow_ups",
    "OLD.task_id",
    "OLD.ended_at>=OLD.started_at",
    "OLD.ended_at",
    "3",
    "OLD.ended_at-OLD.started_at",
    "0",
  );
}

function prune(db, now, id) {
  const cutoff = now - WINDOW_MS;
  if (id == null) db.prepare("DELETE FROM tracking_usage_samples WHERE at<?").run(cutoff);
  else
    db.prepare(`DELETE FROM tracking_usage_samples WHERE owner=(
    SELECT owner FROM tracking_usage_owners WHERE task_id=?) AND at<?`).run(id, cutoff);
}

// Merge sums without turning missing samples into an observed zero. For
// waits only the overlap is measured. A read belongs to its start instant.
function merge(db, id, since, now, timing) {
  const sums = db
    .prepare(`SELECT
    sum(checks) FILTER (WHERE at<=?) AS checks,
    sum(ms*occurrences) FILTER (WHERE mode=0 AND at+ms<=?) AS onlineMs,
    sum(ms*occurrences) FILTER (WHERE mode=1 AND at+ms<=?) AS recoveryMs,
    sum((min(at,?)-max(at-ms,?))*occurrences)
      FILTER (WHERE mode=3 AND at>? AND at-ms<=?) AS userWaitMs
    FROM tracking_usage_samples WHERE owner=(SELECT owner FROM tracking_usage_owners WHERE task_id=?)
      AND at>=?`)
    .get(now, now, now, now, since, since, now, id, since);
  for (const key of ["onlineMs", "recoveryMs", "userWaitMs"]) {
    if (sums[key] != null) timing[key] = (timing[key] ?? 0) + sums[key];
  }
  return sums.checks ?? 0;
}

module.exports = { install, prune, merge };
