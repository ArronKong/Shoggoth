"use strict";

const { randomUUID } = require("node:crypto");
const { estimateContextTokens } = require("../conversation-context-budget");
const {
  REVIEW,
  QUICK,
  HISTORY,
  FACET_PROTOCOL,
  facetsFor,
  eligibleText,
} = require("./profile-evidence.cjs");
const { sha256 } = require("./migration.cjs");
const LIMIT = 128 * 1024,
  OUTPUT = 8192,
  MAX_HISTORY = 3;

// A primary array must parse independently, including every nested object.
// Only an explicitly delimited optional field can be discarded. Never repair
// an unfinished operation, invent a quote or accept an arbitrary JSON prefix.
function isolate(text, primary, limit = OUTPUT) {
  if (typeof text !== "string") return null;
  const body = text
    .trim()
    .replace(/^\x60{3}(?:json)?\s*/u, "")
    .replace(/\s*\x60{3}$/u, "");
  if (Buffer.byteLength(body) <= limit) {
    try {
      const value = JSON.parse(body);
      if (Array.isArray(value?.[primary])) return value;
      return null;
    } catch {}
  }
  const head = body.slice(0, limit);
  const opening = new RegExp('^\\{\\s*"' + primary + '"\\s*:\\s*\\[').exec(head);
  if (!opening) return null;
  let nested = 1,
    quoted = false,
    escaped = false;
  for (let i = opening[0].length; i < head.length; i++) {
    const c = head[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "[") nested++;
    else if (c === "]" && --nested === 0) {
      if (!/^\s*,\s*"(?:facets|historyFacets)"\s*:/u.test(head.slice(i + 1))) return null;
      const prefix = head.slice(0, i + 1) + "}";
      if (Buffer.byteLength(prefix) > limit) return null;
      try {
        return JSON.parse(prefix);
      } catch {
        return null;
      }
    }
  }
  return null;
}
function boundedReview(text, limit) {
  if (typeof text !== "string" || Buffer.byteLength(text) <= limit) return text;
  for (const key of ["operations", "selected"]) {
    const out = isolate(text, key, limit);
    if (out) return JSON.stringify(out);
  }
  return text;
}
function allowed(memory, id) {
  if (!memory.cognition) return false;
  const config = memory.memoryOptions(id);
  return (
    memory.cognition?.enabled(id) &&
    config.textModel?.source !== "local" &&
    config.search?.enabled !== false &&
    process.env.SHOGGOTH_PROFILE_FACETS !== "0"
  );
}
function augment(memory, id, prompt, quick = false, window) {
  try {
    if (!allowed(memory, id)) return { prompt };
    const context = window === undefined ? memory.reviewBudget?.(id) : window;
    if (!Number.isSafeInteger(context) || context < 1) {
      memory.cognition.count("windowUnknown");
      return { prompt };
    }
    const fits = (text) =>
      Buffer.byteLength(text) <= LIMIT && estimateContextTokens(text) + OUTPUT + 1024 <= context;
    const base = prompt + "\n" + (quick ? QUICK : REVIEW);
    if (!fits(base)) {
      memory.cognition.count("noRoom");
      return { prompt };
    }
    memory.cognition.count(
      quick ? "quickPromptTokensEstimated" : "reviewPromptTokensEstimated",
      Math.max(0, estimateContextTokens(base) - estimateContextTokens(prompt)),
    );
    return { prompt: base, facets: true, fits };
  } catch {
    return { prompt };
  }
}
function eligible(owner, profileId, job, workspace) {
  const r = owner.byId.get(job.id);
  if (
    !r ||
    !owner.inScope(r, workspace) ||
    job.revision !== r.revision ||
    r.status !== "active" ||
    r.conflicts.length ||
    r.time.unresolved ||
    owner.stateAt(r, owner.memory.now()) !== "current" ||
    !owner.visible(r) ||
    !owner.memory.recallPolicy.isMemoryVisible(profileId, owner.row(profileId, r))
  )
    return null;
  if (
    !r.origins.some(
      (o) =>
        owner.liveOrigin(o) && (o.manual || o.quoteHash === r.hash || o.excerptHash === r.hash),
    )
  )
    return null;
  const segment = r.segments.find((s) => s.id === job.segment);
  if (
    !segment ||
    r.insufficient.includes(segment.id) ||
    r.labels.some((l) => l.span[0] >= segment.start && l.span[1] <= segment.end)
  )
    return null;
  const text = r.content.slice(segment.start, segment.end);
  if (!eligibleText(text) || Buffer.byteLength(text) > 2048) return null;
  return { text, start: segment.start, id: r.id, hash: r.hash };
}
function prepare(memory, id, primary, nightly, workspace, window) {
  const base = augment(memory, id, primary, false, window);
  if (!base.facets || !nightly || process.env.SHOGGOTH_PROFILE_HISTORY === "0") return base;
  const owner = memory.cognition,
    now = memory.now(),
    lease = randomUUID();
  const { db, user } = owner;
  const jobs = [];
  let prompt = base.prompt;
  try {
    owner.assertCurrent();
    if (owner.indexLag) {
      owner.database.transact(() => owner.syncIndex());
      if (owner.indexLag) return base;
    }
    if (estimateContextTokens(primary) > 24000 || Buffer.byteLength(primary) > 96 * 1024) {
      owner.count("noRoom");
      return base;
    }
    const candidates = db
      .prepare(
        "SELECT * FROM profile_queue WHERE user_id=? AND protocol=? AND state='pending' AND expires<=? ORDER BY turn,id,segment LIMIT 64",
      )
      .all(user, FACET_PROTOCOL, now);
    const skipped = [];
    for (const row of candidates) {
      const evidence = eligible(owner, id, row, workspace);
      if (!evidence) {
        skipped.push(row);
        continue;
      }
      const ref = "h" + (jobs.length + 1);
      const job = { row, ref, ...evidence };
      const proposed =
        base.prompt +
        "\n" +
        HISTORY +
        "\n" +
        JSON.stringify({
          historyCandidates: [...jobs, job].map(({ ref, text }) => ({ ref, text })),
        });
      if (!base.fits(proposed)) {
        skipped.push(row);
        continue;
      }
      jobs.push(job);
      prompt = proposed;
      if (jobs.length === MAX_HISTORY) break;
    }
    owner.database.transact(() => {
      const reserve = db.prepare(
        "UPDATE profile_queue SET lease=?, expires=?,turn=? WHERE user_id=? AND id=? AND revision=? AND segment=? AND protocol=? AND state='pending' AND expires<=?",
      );
      for (const row of skipped)
        reserve.run(null, 0, now, user, row.id, row.revision, row.segment, FACET_PROTOCOL, now);
      for (const { row } of jobs)
        if (
          !reserve.run(
            lease,
            now + 150000,
            now,
            user,
            row.id,
            row.revision,
            row.segment,
            FACET_PROTOCOL,
            now,
          ).changes
        )
          throw new Error("lease");
    });
    if (skipped.length) owner.count("historySkipped", skipped.length);
    if (!jobs.length) return base;
    const leased = db.prepare(
      "SELECT 1 FROM profile_queue WHERE user_id=? AND id=? AND revision=? AND segment=? AND protocol=? AND lease=? AND expires>?",
    );
    const current = (job) =>
      process.env.SHOGGOTH_PROFILE_HISTORY !== "0" &&
      allowed(memory, id) &&
      !!leased.get(
        user,
        job.id,
        job.row.revision,
        job.row.segment,
        FACET_PROTOCOL,
        lease,
        memory.now(),
      ) &&
      eligible(owner, id, job.row, workspace)?.hash === job.hash;
    const check = () => {
      owner.assertCurrent();
      if (!jobs.every(current))
        throw require("../security").serviceError("MEMORY_SOURCE_REVOKED", "历史记忆来源已变化");
    };
    const release = (invalid = false) => {
      try {
        db.prepare(
          "UPDATE profile_queue SET lease=NULL,expires=0,attempts=attempts+?,state=CASE WHEN attempts+?>=3 THEN 'paused' ELSE 'pending' END WHERE user_id=? AND lease=?",
        ).run(+invalid, +invalid, user, lease);
      } catch {} // An interrupted reservation also expires by itself.
    };
    const complete = (value) => {
      let changed = false;
      const responses = Array.isArray(value) ? value.slice(0, 16) : [];
      const next = structuredClone(owner.records);
      const byId = new Map(next.map((r) => [r.id, r]));
      for (const job of jobs) {
        const group = responses.filter((v) => v?.ref === job.ref);
        if (group.length !== 1) {
          owner.count("historyMissing");
          continue;
        }
        if (!current(job)) {
          owner.count("historyStale");
          continue;
        }
        const facets = group[0].facets;
        if (!Array.isArray(facets)) {
          owner.count("historyRejected");
          continue;
        }
        const labels = facetsFor(facets, job.text);
        if (labels.length < facets.length)
          owner.count("historyRejected", facets.length - labels.length);
        const r = byId.get(job.id);
        if (!facets.length) r.insufficient.push(job.row.segment);
        else if (!labels.length) continue;
        else
          r.labels.push(...labels.map((l) => ({ ...l, span: l.span.map((n) => n + job.start) })));
        changed = true;
      }
      if (changed)
        owner.commit(next, { reason: "classify", actor: id, check: () => owner.assertCurrent() });
      release(true);
    };
    owner.metrics.batches++;
    owner.metrics.additionalInputTokens +=
      estimateContextTokens(prompt) - estimateContextTokens(primary);
    const containsHistory = (text) =>
      typeof text === "string" &&
      jobs.some((j) => text.includes(j.text) || (text.length >= 5 && j.text.includes(text)));
    return { prompt, check, complete, release, facets: true, containsHistory };
  } catch {
    return base;
  }
}

// The isolated worker may be the first authority that can name the model's
// active window. Reserve history only once, inside the original generation.
function plan(memory, id, primary, { quick = false, nightly = false, workspace } = {}) {
  const build = (prompt, window) =>
    quick
      ? augment(memory, id, prompt, true, window)
      : prepare(memory, id, prompt, nightly, workspace, window);
  try {
    if (!allowed(memory, id)) return { prompt: primary };
    const window = memory.reviewBudget?.(id);
    if (window != null) return build(primary, window);
  } catch {
    return { prompt: primary };
  }
  const extra = { prompt: primary };
  extra.prepareReview = (size, prompt = primary) => {
    Object.assign(extra, build(prompt, size ?? null));
    return extra.prompt;
  };
  return extra;
}

function annotateKnown(memory, id, known, rows, values) {
  if (!Array.isArray(values) || !allowed(memory, id)) return;
  const owner = memory.cognition,
    next = structuredClone(owner.records);
  let changed = false;
  for (const item of known) {
    if (!item.sharedUser || item.scope !== "user") continue;
    const r = next.find((r) => r.id === item.id);
    if (!r || !owner.visible(r) || r.conflicts.length || r.hash !== sha256(item.content)) continue;
    for (const row of rows) {
      if (row.kind !== "user" || !eligibleText(row.text) || row.text !== r.content) continue;
      const labels = facetsFor(
        values,
        row.text,
        (v) => v.knownId === r.id && v.sourceEventId === row.eventId && v.op === undefined,
      );
      if (!labels.length) continue;
      r.labels = facetsFor([...r.labels, ...labels], r.content);
      changed = true;
    }
  }
  if (changed)
    owner.commit(next, { actor: id, reason: "known-facets", check: () => owner.assertCurrent() });
}
module.exports = { plan, prepare, augment, isolate, boundedReview, annotateKnown };
