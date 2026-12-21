"use strict";

const { digest, fail, normalizeDefinition } = require("./condition-watch-protocol");
const { supportsCriteria } = require("./condition-watch-setup");
const { absenceReschedule, dailyRescheduleCheckpoint } = require("./tracking-reschedule");
const { authorizeAdditionalPage } = require("./tracking-additional-page");
const { addedListings } = require("./tracking-plan-offers");

function resolveWatch(store, target, args, quote) {
  if (args.watchId) return store.require(args.watchId, target, args.expectedRevision);
  const candidates = store
    .list({ scope: target, limit: 128 })
    .watches.filter(
      (row) =>
        ["paused", "enabled"].includes(row.state) && row.target.sessionId === target.sessionId,
    );
  if (!candidates.length) fail("WATCH_NOT_FOUND");
  const named = candidates.filter(({ id, definition }) =>
    [
      id,
      definition.name,
      definition.source.url,
      definition.additionalPage?.url,
      definition.source.sku,
    ].some((value) => value && quote.includes(value)),
  );
  const matches = named.length ? named : candidates;
  if (matches.length !== 1)
    return {
      choices: matches.map(({ id, revision, definition }) => ({
        watchId: id,
        expectedRevision: revision,
        name: definition.name,
      })),
    };
  return matches[0];
}

// Check both the quoted part and the full instruction. A general question,
// a hypothetical example or a clipped negation cannot authorize a move.
function requestedReschedule(text, quote, predicate) {
  if (
    !text.includes(quote) ||
    /不(?:要|用|改|必|应|允许|需|打算|想|能)|别(?:改|动|调|推)|暂缓|禁止|取消|撤销|例如|举例|示例|假如|如果|是否|能否|可否|能不能|可不可以|什么时|何时|[？?]|\b(?:not|never|avoid|cancel|example|what time|when is|don't|don’t)\b/iu.test(
      text,
    )
  )
    return false;
  const change =
    /(?:改[成到为至]|修改|更改|变更|推迟|延后|顺延|延期|提前|移至|移到|挪[到至]|调整|调[到成至]|延长|改期|换[成到]|\b(?:reschedule|move|shift|change|set|postpone|delay|extend|bring forward)\b)/iu;
  const temporal =
    /(?:\d{1,4}[:：年月日时点分天周/-]|[一二三四五六七八九十两]点|[今明后]天|周[日末一二三四五六天]|星期|时区|[上下]午|今晚|明早|[上下]周|\b(?:tomorrow|today|noon|midnight|next|sunday|monday|tuesday|wednesday|thursday|friday|saturday|time zone|[0-9]+\s*(?:am|pm|days?|hours?|minutes?))\b)/iu;
  if (!change.test(quote) || !temporal.test(quote)) return false;
  const beijing = /北京时间|上海时间/u.test(text);
  if (beijing && predicate.timeZone && predicate.timeZone !== "Asia/Shanghai") return false;
  // For an explicit 24-hour wall clock do not silently change the time.
  const clocks = [...quote.matchAll(/(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)/gu)];
  if (clocks.length === 1 && !/[上下]午|晚上|\b(?:am|pm)\b/iu.test(quote)) {
    const [, hour, minute] = clocks[0];
    const zone = predicate.timeZone ?? (beijing ? "Asia/Shanghai" : null);
    const at =
      predicate.localTime ??
      (zone &&
        new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          hourCycle: "h23",
          hour: "2-digit",
          minute: "2-digit",
        }).format(predicate.at));
    if (at && at !== hour.padStart(2, "0") + ":" + minute) return false;
  }
  return true;
}

function planAmendment(watch, amend, quote, now, text = quote) {
  if (!["enabled", "paused"].includes(watch.state) || !watch.binding) fail("WATCH_CONFLICT");
  const prior = watch.definition;
  const proposed = { ...prior, ...amend };
  for (const key of [
    "reviewInstruction",
    "compareOffers",
    "comparePage",
    "additionalPage",
    "dailyDigest",
    "diagnosticLog",
  ])
    if (proposed[key] === null) delete proposed[key];
  if (
    !amend.action &&
    prior.action !== "agent_run" &&
    (proposed.reviewInstruction ||
      proposed.compareOffers ||
      proposed.comparePage ||
      proposed.diagnosticLog)
  )
    proposed.action = "agent_review";
  else if (
    !amend.action &&
    prior.action !== "agent_run" &&
    prior.diagnosticLog &&
    amend.diagnosticLog === null
  )
    proposed.action = "rule_notify";
  const definition = normalizeDefinition(proposed);
  if (
    (definition.deadlineAt !== null && definition.deadlineAt <= now) ||
    digest(prior.source) !== digest(definition.source)
  )
    fail();
  let cutoffChange;
  if (absenceReschedule(prior, definition, now)) {
    if (definition.predicate.op === "missing_daily" && !(watch.checkpoint?.dueAt > now))
      fail("WATCH_CONFLICT");
    if (!requestedReschedule(text, quote, definition.predicate)) fail("WATCH_SETUP_CRITERIA");
    // Reads can close a daily reporting period without bumping revision.
    // Keep confirmation bound to the exact two cutoffs in the preview.
    cutoffChange =
      definition.predicate.op === "missing_daily"
        ? {
            before: watch.checkpoint.dueAt,
            after: dailyRescheduleCheckpoint(watch, definition, now).dueAt,
          }
        : { before: prior.predicate.at, after: definition.predicate.at };
  }
  if (
    definition.reviewInstruction !== prior.reviewInstruction &&
    !supportsCriteria(definition.reviewInstruction, [prior.reviewInstruction ?? "", quote])
  )
    fail("WATCH_SETUP_CRITERIA");
  if (
    definition.source.kind === "log_file" &&
    definition.predicate.contains !== prior.predicate.contains &&
    !quote.includes(definition.predicate.contains)
  )
    fail("WATCH_ACCESS_DENIED");
  const changes = [...new Set([...Object.keys(prior), ...Object.keys(definition)])].filter(
    (key) => digest(prior[key] ?? null) !== digest(definition[key] ?? null),
  );
  if (!changes.length) fail("WATCH_CONFLICT");
  const additions = addedListings(prior, definition, quote);
  if (changes.includes("additionalPage")) {
    if (changes.length !== 1 || amend.additionalPage === undefined) fail("WATCH_ACCESS_DENIED");
    additions.push(...authorizeAdditionalPage(watch, definition, quote, text));
  }
  return {
    definition,
    changes,
    additions,
    ...(cutoffChange && { cutoffChange }),
    addsReview: prior.action === "rule_notify" && definition.action === "agent_review",
  };
}

module.exports = { resolveWatch, planAmendment };
