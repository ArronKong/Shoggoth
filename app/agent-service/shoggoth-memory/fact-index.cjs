"use strict";

// The side index is disposable. It holds hashes and calendar coordinates only.
// Every candidate, including the connecting edges of a path, must pass the
// current file, workspace, sharing, revocation and project checks on this read.
const { createHash } = require("node:crypto");
const { foldChinese, planCjkQueryTerms } = require("./cjk-query.cjs");
const { triggerExcerpt } = require("./trigger-presentation.cjs");
const { civilDay, factWindow, grade, rankCalendar } = require("./recall-calendar.cjs");
const digest = (s) => createHash("sha256").update(s).digest("hex");
const format = 3;
const key = (r) => JSON.stringify([r.path, r.startLine, r.endLine]);
const clean = (text) =>
  foldChinese(triggerExcerpt(text) || "")
    .replace(/[「」『』“”"]/gu, "")
    .trim();
const name = String.raw`[\p{L}\p{N}._+-]{2,36}`;
const rules = [
  [
    "alias",
    new RegExp(
      `^(${name})[，, ]*(?:又叫|简称为?|也叫|别名为?|又名|也称为?|\\s+aka\\s+)\\s*(${name})$`,
      "u",
    ),
  ],
  [
    "part",
    new RegExp(
      `^(${name})\\s*(?:是|属于|隶属)\\s*(${name}?)\\s*(?:的(?:核心)?(?:功能|项目|产品|模块|子项目))?$`,
      "u",
    ),
  ],
  [
    "owner",
    new RegExp(
      `^(${name})\\s*(?:负责|主导|接手)\\s*(${name}?)(?:的?(?:设计|开发|维护|工作))?$`,
      "u",
    ),
  ],
  ["owner", new RegExp(`^(${name})\\s*(?:的负责人是|由)\\s*(${name}?)(?:负责)?$`, "u")],
  ["uses", new RegExp(`^(${name})\\s*(?:使用|采用|用的是)\\s*(${name})$`, "u")],
  [
    "activity",
    new RegExp(`^(${name})\\s*(?:最近在|正在|在改|在做|在设计|在开发)\\s*(${name})$`, "u"),
  ],
];
function relations(raw) {
  const edges = [];
  for (const part of clean(raw.slice(0, 4096))
    .split(/[。！？!?；;\n]/u)
    .slice(0, 24)) {
    const line = part.trim().replace(/^(?:[-*]\s*|\d{4}-\d\d-\d\d[：: ]+)+/u, "");
    if (
      /不再|没有|并非|如果|假设|可能|不是|未确认|别再|暂未|是否|取消|误记|疑似|不负责|并未|也许|尚未|好像|据说|曾经|听说/u.test(
        line,
      )
    )
      continue;
    for (const [kind, pattern] of rules) {
      if (kind === "part" && !/属于|隶属|的(?:核心)?(?:功能|项目|产品|模块|子项目)$/u.test(line))
        continue;
      const m = pattern.exec(line);
      if (!m || m[1] === m[2]) continue;
      edges.push(
        kind === "owner" && /的负责人是|由.+负责$/u.test(line)
          ? [kind, m[2], m[1]]
          : [kind, m[1], m[2]],
      );
      break;
    }
  }
  return edges;
}
function recordedDay(row) {
  const match = /^memory\/(\d{4}-\d\d-\d\d)\.md$/u.exec(row.canonicalRelativePath || row.path);
  return match ? civilDay(match[1]) : null;
}
// This symbol never crosses IPC or changes a memory item's public fields.
const sourceDay = Symbol("source-day");
const windowOf = (r) => factWindow(r.snippet, r[sourceDay] ?? recordedDay(r));
const validPath = /^(?:USER|MEMORY|memory\/\d{4}-\d\d-\d\d)\.md$/u;
function topicWords(text) {
  const words = planCjkQueryTerms(text);
  return (words.length ? words : clean(text).match(/[\p{L}\p{N}]{2,}/gu) || []).filter(
    (w) =>
      !/^(?:什么时候|记得|那个|这个|what|was|the|did|which|from|when|and|have|that|were|how|for|who|are)$/u.test(
        w,
      ),
  );
}
function relevance(text, terms) {
  const s = clean(text),
    matches = terms.filter((t) => s.includes(t)).length;
  return matches ? matches / terms.length : 0;
}
function wantsRelations(query) {
  return /(?:谁|负责|项目|简称|别名|最近|使用|属于|在做|进度|功能|叫什么|是什么|哪[个位家]|who|owns?|alias|project)/iu.test(
    query,
  );
}
function setup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS memory_fact_lookup (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL,
    first_day INTEGER, until_day INTEGER, connected INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS memory_fact_dates ON memory_fact_lookup(first_day,until_day);
  CREATE TABLE IF NOT EXISTS memory_fact_edges (
    id TEXT NOT NULL, kind TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL,
    PRIMARY KEY(id,kind,a,b)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS memory_edge_from ON memory_fact_edges(a);
  CREATE INDEX IF NOT EXISTS memory_edge_to ON memory_fact_edges(b);`);
}
// Work in bounded synchronous SQLite transactions. A later query continues a
// partial rebuild. No re-encoding of previously indexed passages is required.
function refresh(db, signal) {
  setup(db);
  const delta = db
    .prepare(`SELECT c.id,c.hash,c.path,c.text AS snippet FROM memory_index_chunks c
    LEFT JOIN memory_fact_lookup f ON c.id=f.id AND f.version=? AND f.hash=c.hash
    WHERE c.source='memory' AND f.id IS NULL LIMIT 128`)
    .all(format);
  const removed = db
    .prepare(`SELECT id FROM memory_fact_lookup f WHERE NOT EXISTS
    (SELECT 1 FROM memory_index_chunks c WHERE f.id=c.id) LIMIT 256`)
    .all();
  if (!delta.length && !removed.length) return false;
  const del = db.prepare("DELETE FROM memory_fact_edges WHERE id=?");
  const drop = db.prepare("DELETE FROM memory_fact_lookup WHERE id=?");
  const put = db.prepare("INSERT OR REPLACE INTO memory_fact_lookup VALUES(?,?,?,?,?,?)");
  const add = db.prepare("INSERT OR IGNORE INTO memory_fact_edges VALUES(?,?,?,?)");
  db.exec("SAVEPOINT fact_lookup_batch");
  try {
    for (const row of removed) {
      del.run(row.id);
      drop.run(row.id);
    }
    for (const row of delta) {
      signal?.throwIfAborted();
      const eligible = validPath.test(row.path);
      const window = eligible && windowOf(row),
        edges = eligible ? relations(row.snippet) : [];
      del.run(row.id);
      // Relative dates depend on the authorized source message's civil day.
      // A later daily file can belong to another week. Retain such rows in
      // the undated pool until we can resolve that source in a read view.
      const relative = window?.explicit && !/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}/u.test(row.snippet);
      put.run(
        row.id,
        format,
        row.hash,
        relative ? null : (window?.start ?? null),
        relative ? null : (window?.end ?? null),
        +!!edges.length,
      );
      for (const [kind, a, b] of edges)
        add.run(row.id, kind, digest(a.slice(0, 2)), digest(b.slice(0, 2)));
    }
    db.exec("RELEASE fact_lookup_batch");
    return delta.length === 128 || removed.length === 256;
  } catch (error) {
    db.exec("ROLLBACK TO fact_lookup_batch; RELEASE fact_lookup_batch");
    throw error;
  }
}
const projection = `SELECT c.id,c.path,c.source,c.start_line AS startLine,c.end_line AS endLine,c.text AS snippet,
  m.importance,m.triggers,m.project_key AS projectKey,p.origin_class AS originClass,p.session_kind AS sessionKind,
  p.observed_at AS observedAt,p.supersedes_key AS supersedesKey FROM memory_index_chunks c
  JOIN memory_fact_lookup f ON f.id=c.id AND f.hash=c.hash AND f.version=${format}
  LEFT JOIN memory_index_chunk_recall_metadata m ON m.chunk_id=c.id
  LEFT JOIN memory_index_chunk_provenance p ON p.chunk_id=c.id WHERE c.source='memory' AND `;
function materialize(index, row, score) {
  const { originClass, sessionKind, observedAt, supersedesKey, ...result } = row;
  // Some FTS chunks end with the delimiter of the *next* entry. Never use
  // a neighbour's metadata or expose its ID. Match the exact author lines
  // against the current file before checking the narrowed range's authority.
  const lines = row.snippet.split("\n");
  const marker = (line) =>
    !line.trim() ||
    /^\s*<!-- (?:\/shoggoth-memory-entry|shoggoth-memory-entry:[\w.:-]+) -->\s*$/u.test(line);
  while (lines.length && marker(lines[0])) {
    lines.shift();
    result.startLine++;
  }
  while (lines.length && marker(lines.at(-1))) lines.pop();
  if (!lines.length) return null;
  result.endLine = result.startLine + lines.length - 1;
  result.snippet = lines.join("\n");
  if (result.endLine > row.endLine || !index.isCurrent(result)) return null;
  const source = index.readIndexedSource(row.path, row.source).text;
  const original = source
    .split(/\r?\n/u)
    .slice(result.startLine - 1, result.endLine)
    .join("\n")
    .replace(/[ \t]*<!-- project:workspace:[a-f0-9]{64} -->[ \t]*$/gmu, "");
  if (original.trim() !== result.snippet.trim()) return null;
  return {
    ...result,
    score,
    provenance: {
      originClass,
      sessionKind,
      observedAt,
      ...(supersedesKey ? { supersedesKey } : {}),
    },
  };
}
// Match the user's actual object names first. Each step retains its parent
// evidence. Ambiguous joins are left to the normal retrieval path.
function graphRows(rows, query, plan) {
  const q = clean(query);
  const edges = rows.flatMap((row) =>
    relations(row.snippet).map(([kind, a, b]) => ({ kind, a, b, row })),
  );
  const ordered = rankCalendar(edges, plan, (e) => windowOf(e.row));
  if (!plan)
    ordered.sort(
      (a, b) => (windowOf(b.row)?.start ?? -Infinity) - (windowOf(a.row)?.start ?? -Infinity),
    );
  const owners = new Map();
  for (const e of ordered) {
    if (e.kind !== "owner" || (plan && grade(plan, windowOf(e.row)) < 0)) continue;
    const date = windowOf(e.row)?.start;
    if (!owners.has(e.b)) owners.set(e.b, { date, people: new Set() });
    if (owners.get(e.b).date === date) owners.get(e.b).people.add(e.a);
  }
  const visited = new Set(),
    results = [];
  let names = new Set(ordered.flatMap((e) => [e.a, e.b]).filter((n) => q.includes(n)));
  for (let depth = 0; depth <= 2 && names.size; depth++) {
    const next = new Set();
    for (const e of ordered) {
      if (visited.has(e) || (!names.has(e.a) && !names.has(e.b))) continue;
      if (
        e.kind === "owner" &&
        plan?.kind !== "compare" &&
        owners.get(e.b)?.date !== windowOf(e.row)?.start
      )
        continue;
      if (plan && grade(plan, windowOf(e.row)) < 0) continue;
      visited.add(e);
      results.push(e.row);
      const target = names.has(e.a) ? e.b : e.a;
      if (e.kind === "activity" || depth >= 2) continue;
      if (e.kind === "owner" && owners.get(e.b)?.people.size > 1) continue;
      if (
        e.kind === "alias" &&
        edges.some(
          (x) => x !== e && x.kind === "alias" && (x.a === e.b || x.b === e.b) && x.a !== e.a,
        )
      )
        continue;
      next.add(target);
    }
    names = next;
  }
  return [...new Set(results)];
}
// Only a complete, unambiguous path can serve as a temporary trigger.
// Recompute it after shared ranking so a displaced or withdrawn parent
// cannot lend its name to an isolated activity.
function relationshipTrigger(rows, query, plan) {
  if (plan?.explicit || !/谁|负责|进度|在做|功能|最近|使用|属于|who|owns?/iu.test(query))
    return null;
  const path = graphRows(rows, query, plan);
  if (path.length < 2 || path.length > 3) return null;
  const edges = path.map((row) => relations(row.snippet));
  if (edges.some((values) => values.length !== 1)) return null;
  const kinds = edges.map(([e]) => e[0]);
  if (new Set(kinds).size !== kinds.length) return null;
  const [, a, b] = edges[0][0],
    q = clean(query);
  const anchor = [a, b].find((name) => q.includes(name));
  if (!anchor || path.some((row) => row.snippet.length > 420)) return null;
  return { path, anchor };
}
function connectedRows(index, query, plan, minScore, signal) {
  const q = clean(query.slice(0, 256));
  let starts = new Set(
    Array.from({ length: Math.max(0, q.length - 1) }, (_, i) => q.slice(i, i + 2)),
  );
  const rows = new Map(),
    visited = new Set();
  for (let depth = 0; depth <= 2 && starts.size; ++depth) {
    const keys = [...new Set([...starts].map((s) => digest(s.slice(0, 2))))].slice(0, 128);
    const slots = keys.map(() => "?").join(",");
    const stmt = index.db.prepare(
      projection +
        `c.id IN (SELECT id FROM memory_fact_edges
      WHERE a IN (${slots}) OR b IN (${slots})) ORDER BY f.first_day DESC LIMIT 96`,
    );
    const next = new Set();
    for (const row of stmt.iterate(...keys, ...keys)) {
      signal?.throwIfAborted();
      if (visited.has(row.id) || !validPath.test(row.path)) continue;
      const edges = relations(row.snippet);
      const matched = edges.filter(([, a, b]) =>
        depth ? starts.has(a) || starts.has(b) : q.includes(a) || q.includes(b),
      );
      if (!matched.length) continue;
      visited.add(row.id);
      const hit = materialize(index, row, 1 / (1 + depth * 0.25));
      if (!hit || hit.score < minScore) continue;
      rows.set(row.id, hit);
      for (const [kind, a, b] of matched)
        if (kind !== "activity") {
          next.add(a);
          next.add(b);
        }
    }
    starts = next;
  }
  return graphRows([...rows.values()], query, plan);
}
function supplement(index, query, plan, related, minScore, signal) {
  const db = index.db,
    words = topicWords(plan?.subject || query);
  if (!words.length && !related) return [];
  if (refresh(db, signal)) index.continueFactRefresh();
  const extra = new Map();
  if (plan && words.length) {
    const condition =
      plan.spans.length && (plan.kind !== "compare" || plan.spans.length === 2)
        ? plan.spans.map(() => "(f.first_day<? AND f.until_day>?)").join(" OR ")
        : "f.first_day<=?";
    const params =
      condition === "f.first_day<=?" ? [plan.day] : plan.spans.flatMap((s) => [s.end, s.start]);
    for (const row of db
      .prepare(
        projection +
          "(" +
          condition +
          " OR f.first_day IS NULL) ORDER BY f.first_day DESC LIMIT 384",
      )
      .iterate(...params)) {
      signal?.throwIfAborted();
      if (!validPath.test(row.path)) continue;
      const score = relevance(row.snippet, words);
      if (score < Math.max(0.5, minScore)) continue;
      const hit = materialize(index, row, score);
      if (hit) {
        const day = index.originalDay?.(hit);
        if (day) hit[sourceDay] = civilDay(day);
        if (grade(plan, windowOf(hit)) > 0) extra.set(key(hit), hit);
      }
      if (extra.size >= 48) break;
    }
  }
  if (related) {
    for (const row of connectedRows(index, query, plan, minScore, signal).slice(0, 12))
      extra.set(key(row), row);
  }
  return [...extra.values()];
}
function enrich(index, query, options, rows) {
  const { plan, related, maxResults, minScore, signal } = options;
  if (!plan && !related) return rows;
  let extra;
  try {
    extra = supplement(index, query, plan, related, minScore, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code !== "ERR_SQLITE_ERROR") throw error;
    index.logger?.warn?.("memory: local fact index unavailable");
    extra = [];
  }
  const values = new Map(rows.map((r) => [key(r), r]));
  // Prefer native scores, snippet boundaries and trust metadata where present.
  const additions = extra.map((r) => {
    const original = values.get(key(r));
    if (original && r[sourceDay] !== undefined) return { ...original, [sourceDay]: r[sourceDay] };
    return original || r;
  });
  const seen = new Set(additions.map(key));
  const combined = [
    ...additions,
    ...rows.filter(
      (r) =>
        !seen.has(key(r)) &&
        !additions.some(
          (hit) =>
            hit.path === r.path &&
            hit.startLine >= r.startLine &&
            hit.endLine <= r.endLine &&
            triggerExcerpt(r.snippet) === triggerExcerpt(hit.snippet),
        ),
    ),
  ];
  if (!plan) return combined.slice(0, maxResults);
  const terms = topicWords(plan.subject);
  const relevant = [],
    rest = [];
  for (const row of combined) {
    const onTopic = !terms.length || relevance(row.snippet, terms) >= 0.5;
    if (onTopic && grade(plan, windowOf(row)) > 0) relevant.push(row);
    else rest.push(row);
  }
  // A secondary history hit can help with context, but a different day
  // cannot answer a precise question about this date.
  return [
    ...rankCalendar(relevant, plan, windowOf),
    ...rest.filter((row) => !plan.explicit || !windowOf(row) || grade(plan, windowOf(row)) > 0),
  ].slice(0, maxResults);
}
module.exports = {
  enrich,
  wantsRelations,
  windowOf,
  sourceDay,
  topicWords,
  relevance,
  relations,
  graphRows,
  relationshipTrigger,
  refresh,
};
