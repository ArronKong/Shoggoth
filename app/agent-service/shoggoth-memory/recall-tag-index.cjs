"use strict";

const { fileRanges, tagsForRange, neutral } = require("./recall-tags.cjs");

// This cache is deliberately separate from curated metadata. Native project
// annotations can restrict access. A derived ranking hint must never do so.
const VERSION = 1,
  LIMIT = 128;
const fields = "c.id,c.path,c.source,c.start_line,c.end_line,c.hash,s.hash AS source_hash";
const from =
  " FROM memory_index_chunks c JOIN memory_index_sources s ON s.path=c.path AND s.source=c.source ";
const join =
  " LEFT JOIN memory_auto_recall a ON a.id=c.id AND a.hash=c.hash AND a.source_hash=s.hash AND a.version=" +
  VERSION;
const schema = `CREATE TABLE IF NOT EXISTS memory_auto_recall(
  id TEXT PRIMARY KEY REFERENCES memory_index_chunks(id) ON DELETE CASCADE,
  hash TEXT NOT NULL, source_hash TEXT NOT NULL, version INTEGER NOT NULL,
  importance INTEGER NOT NULL CHECK(importance BETWEEN 1 AND 10), project_key TEXT, directory_key TEXT
) STRICT;`;

function resolveBatch(source, rows) {
  const ranges = new Map(),
    sessions = new Map();
  return rows.map((row) => {
    let tags = neutral;
    if (row.source === "sessions") {
      if (!sessions.has(row.path)) sessions.set(row.path, source.session(row.path));
      tags = sessions.get(row.path);
    } else {
      if (!ranges.has(row.path)) {
        const items = source.entries(row.path);
        ranges.set(
          row.path,
          fileRanges(
            items.filter((item) => item.fileHash === row.source_hash),
            source.confirmed,
          ),
        );
      }
      tags = tagsForRange(ranges.get(row.path), row.start_line, row.end_line);
    }
    return { ...row, ...tags };
  });
}

class RecallTagIndex {
  constructor(index, source) {
    this.index = index;
    this.source = source;
    this.live = new Map();
  }
  setup(db) {
    db.exec(schema);
  }
  get columns() {
    return (
      fields +
      ",a.importance AS autoImportance,a.project_key AS autoProject,a.directory_key AS autoDirectory"
    );
  }
  get join() {
    return join;
  }

  // The authorised read view is already open during candidate admission.
  // Serve fresh tags immediately, even if background indexing is incomplete.
  admit(candidates, metadata) {
    const rows = candidates
      .map((c) => metadata.get(c.id))
      .filter((row) => row && (row.source === "sessions" || row.autoImportance == null));
    for (const { id, hash, source_hash, importance, projectKey, directoryKey } of resolveBatch(
      this.source,
      rows,
    )) {
      this.live.set(id, { hash, source_hash, importance, projectKey, directoryKey });
      if (this.live.size > 2048) this.live.delete(this.live.keys().next().value);
    }
  }
  apply(row) {
    const fresh = this.live.get(row.id);
    const useLive =
      fresh &&
      fresh.hash === row.hash &&
      fresh.source_hash === row.source_hash &&
      (row.source === "sessions" || row.autoImportance == null);
    row.importance ??= useLive ? fresh.importance : row.autoImportance;
    const alias = useLive ? fresh.directoryKey : row.autoDirectory;
    if (!row.project_key || (alias && row.project_key === alias))
      row.project_key = useLive ? fresh.projectKey : row.autoProject;
  }

  // The native ranker also forwards its hints to promotions, borrowed memory
  // and receipts. Return only the source's own annotations on those paths.
  restoreDeclared(results) {
    if (!results?.length) return results;
    const get = this.index.db.prepare(
      "SELECT m.importance,m.project_key FROM memory_index_chunks c " +
        "LEFT JOIN memory_index_chunk_recall_metadata m ON m.chunk_id=c.id " +
        "WHERE c.path=? AND c.source=? AND c.start_line=? AND c.end_line=? LIMIT 1",
    );
    return results.map((result) => {
      if (result.importance == null && !result.projectKey) return result;
      const row = get.get(result.path, result.source, result.startLine, result.endLine);
      const { importance, projectKey, ...rest } = result;
      if (row?.importance != null) rest.importance = row.importance;
      if (row?.project_key) rest.projectKey = row.project_key;
      return rest;
    });
  }

  // Fill existing and new chunks in the same bounded path. There is no
  // embedding invalidation and no body, model or raw path in the cache.
  async batch() {
    const index = this.index,
      db = index.db,
      signal = index.lifetime.signal;
    const rows = db
      .prepare("SELECT " + fields + from + join + " WHERE a.id IS NULL LIMIT ?")
      .all(LIMIT);
    if (!rows.length) return false;
    const updates = await index.withAsyncCandidateReadView(signal, () =>
      resolveBatch(this.source, rows),
    );
    signal.throwIfAborted();
    if (db !== index.db || index.closing) return false;
    index.host.assertCurrent();
    const put = db.prepare(
      "INSERT OR REPLACE INTO memory_auto_recall SELECT c.id,c.hash,s.hash,?,?,?,?" +
        from +
        " WHERE c.id=? AND c.hash=? AND s.hash=?",
    );
    db.exec("SAVEPOINT auto_recall_batch");
    try {
      for (const row of updates)
        put.run(
          VERSION,
          row.importance,
          row.projectKey,
          row.directoryKey ?? null,
          row.id,
          row.hash,
          row.source_hash,
        );
      db.exec("RELEASE auto_recall_batch");
    } catch (error) {
      db.exec("ROLLBACK TO auto_recall_batch; RELEASE auto_recall_batch");
      throw error;
    }
    return rows.length === LIMIT;
  }
  schedule() {
    const index = this.index;
    if (this.timer || this.work || index.closing || !index.db || !index.settings.enabled) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (index.closing || !index.db || !index.settings.enabled) return;
      if (index.foregroundSyncs) return this.schedule();
      const revision = () =>
        index.db.prepare("SELECT revision FROM memory_index_state WHERE id=1").get()?.revision;
      this.work = (async () => {
        const started = revision();
        if (started === this.completed) return false;
        if ((await this.batch()) || started !== revision()) return true;
        this.completed = started;
        return false;
      })()
        .catch(() => {
          // A new sync may retry a failed optional batch. Normal recall is
          // still available from the live, authorized admission view.
          if (!index.closing) index.logger.warn?.("memory: automatic tag refresh deferred");
          return false;
        })
        .then((more) => {
          this.work = null;
          if (more) this.schedule();
        });
    }, 150);
    this.timer.unref?.();
  }
  async close() {
    clearTimeout(this.timer);
    await this.work;
    this.live.clear();
  }
}
module.exports = { RecallTagIndex, resolveBatch };
