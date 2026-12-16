"use strict";

// A projection for the first-party context page. No transcript content, runtime
// references, tool arguments or snapshot text can cross the Service boundary.
const { validResponseMetadata } = require("../chat-response-metadata");
const { findProfileSession, listProfileSessions } = require("./chat-session-lookup");
const { validComposition } = require("./product-context-protocol");
const { readEvents } = require("./transcript-read");
const { serviceError } = require("./security");
const { detectSecrets } = require("./secret-detector");

const LIMIT = 60,
  TOOL_LIMIT = 10;
const usageKeys = [
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "totalTokens",
];
const countKeys = ["userMessages", "replies", "toolCalls", "compactions"];
const exact = (v, fields) =>
  v !== null &&
  typeof v === "object" &&
  Object.getPrototypeOf(v) === Object.prototype &&
  Reflect.ownKeys(v).length === fields.length &&
  fields.every((key) => Object.hasOwn(v, key));
const id = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(v);
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const label = (v) =>
  typeof v === "string" &&
  v.length <= 80 &&
  v.trim() !== "" &&
  !/[\p{Cc}\p{Bidi_Control}\p{Surrogate}\u2028\u2029]/u.test(v);
const name = (v) =>
  typeof v === "string" &&
  /^[\p{L}\p{N}_][\p{L}\p{N}_.:/+@-]{0,127}$/u.test(v) &&
  Buffer.byteLength(v) <= 128;
const context = (v) =>
  exact(v, ["usedTokens", "windowTokens", "quality"]) &&
  count(v.usedTokens) &&
  count(v.windowTokens) &&
  v.windowTokens > 0 &&
  ["exact", "estimated"].includes(v.quality);
const rows = (v, limit, key, valid) =>
  Array.isArray(v) &&
  v.length <= limit &&
  Array.from(v).every(valid) &&
  new Set(v.map((item) => item[key])).size === v.length;

function validTurn(t) {
  return (
    exact(t, ["runId", "at", "durationMs", "model", "context", ...usageKeys, "toolCalls"]) &&
    id(t.runId) &&
    count(t.at) &&
    (t.durationMs === null || count(t.durationMs)) &&
    (t.model === null || name(t.model)) &&
    (t.context === null || context(t.context)) &&
    usageKeys.every((key) => t[key] === null || count(t[key])) &&
    count(t.toolCalls)
  );
}

function validContextStats(v) {
  if (!id(v?.profileId) || typeof v.truncated !== "boolean") return false;
  if (v.sessionId === null) {
    if (
      !exact(v, ["profileId", "sessionId", "truncated", "sessions"]) ||
      !rows(
        v.sessions,
        LIMIT,
        "id",
        (item) =>
          exact(item, ["id", "title", "updatedAt"]) &&
          id(item.id) &&
          (item.title === null || label(item.title)) &&
          count(item.updatedAt),
      )
    )
      return false;
  } else {
    if (
      !exact(v, [
        "profileId",
        "sessionId",
        "updatedAt",
        "runId",
        "current",
        "composition",
        "turns",
        "truncated",
        "turnOffset",
        "counts",
        "tools",
      ]) ||
      !id(v.sessionId) ||
      !count(v.updatedAt) ||
      !(v.current === null || context(v.current)) ||
      !rows(v.turns, LIMIT, "runId", validTurn) ||
      !count(v.turnOffset) ||
      v.truncated !== v.turnOffset > 0 ||
      (v.truncated && v.turns.length !== LIMIT) ||
      !(v.runId === null
        ? !v.turns.length && v.composition === null
        : v.turns.some((t) => t.runId === v.runId)) ||
      !(v.composition === null || validComposition(v.composition)) ||
      !exact(v.counts, countKeys) ||
      !countKeys.every((key) => count(v.counts[key])) ||
      !rows(
        v.tools,
        TOOL_LIMIT,
        "name",
        (tool) =>
          exact(tool, ["name", "count"]) && name(tool.name) && count(tool.count) && tool.count > 0,
      )
    )
      return false;
  }
  return Buffer.byteLength(JSON.stringify(v)) < 60 * 1024;
}

function missing() {
  throw serviceError("EXTENSION_NOT_FOUND", "会话或轮次不可用");
}

function visible({ chatSessionStore, coordinator, isGroupCronJob }, session, profileId) {
  if (
    session?.profileId !== profileId ||
    !id(session.id) ||
    !id(session.sessionKey) ||
    !["ready", "binding", "draft"].includes(session.status) ||
    coordinator.isInternalChatSession(session.sessionKey) ||
    coordinator.isBackgroundTaskSession(session.sessionKey)
  )
    return false;
  const origin = chatSessionStore.getCronSessionOrigin(session.sessionKey);
  return !origin || !isGroupCronJob(origin.cronJobId);
}

// Check original titles before clipping. Batch the usual safe case, isolating
// sensitive values only when necessary.
function safeNames(values, assertSecretSafe) {
  const clean = new Set();
  function check(part) {
    if (!part.length) return;
    try {
      if (assertSecretSafe(JSON.stringify(part)) !== false) {
        for (const text of part) clean.add(text);
        return;
      }
    } catch {
      /* Hide unsafe labels, retain unrelated rows. */
    }
    if (part.length > 1) {
      const mid = Math.floor(part.length / 2);
      check(part.slice(0, mid));
      check(part.slice(mid));
    }
  }
  check(
    [...new Set(values)].filter((value) => {
      if (typeof value !== "string" || !value) return false;
      const { matches, ambiguous } = detectSecrets(value);
      return !matches.length && !ambiguous.length;
    }),
  );
  return clean;
}

function sessionList(deps, profileId) {
  const sessions = [];
  const recent = listProfileSessions(deps.chatSessionStore, profileId)
    .filter((session) => session.profileId === profileId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  for (const session of recent) {
    if (!visible(deps, session, profileId)) continue;
    sessions.push({ id: session.id, updatedAt: session.updatedAt, title: session.title });
    if (sessions.length > LIMIT) break;
  }
  const truncated = sessions.length > LIMIT;
  if (truncated) sessions.pop();
  const safe = safeNames(
    sessions.map((item) => item.title),
    deps.assertSecretSafe,
  );
  for (const item of sessions) {
    const title = safe.has(item.title)
      ? item.title.slice(0, 80).replace(/\p{Surrogate}$/u, "")
      : null;
    item.title = label(title) ? title : null;
  }
  return { profileId, sessionId: null, sessions, truncated };
}

function ownedRun({ workDispatcher, coordinator }, session, runId, events) {
  if (!id(runId)) return null;
  const run = workDispatcher.getRunReadOnly
    ? workDispatcher.getRunReadOnly(runId)
    : workDispatcher.getRun(runId);
  if (
    run?.id !== runId ||
    run.profileId !== session.profileId ||
    coordinator.getRunSessionKey(run) !== session.sessionKey
  )
    return null;
  if (
    run.source === "cron" &&
    ["pending", "silent"].includes(coordinator.getCronOutput(run, events)?.disposition)
  )
    return null;
  return run;
}

function turnFor({ coordinator }, session, { run, inputAt, terminal, toolCalls }) {
  let meta = terminal.content.responseMetadata;
  if (!validResponseMetadata(meta)) {
    meta = coordinator.getRunMessageMetadata?.(run.id, {
      profileId: session.profileId,
      sessionKey: session.sessionKey,
    });
    if (!validResponseMetadata(meta)) meta = null;
  }
  const model = meta?.models?.length === 1 ? meta.models[0] : null;
  const at = run.finishedAt ?? terminal.occurredAt;
  const start = [run.createdAt, run.startedAt, inputAt].find((time) => count(time) && time <= at);
  return {
    runId: run.id,
    at,
    durationMs: start === undefined ? null : at - start,
    model: name(model) ? model : null,
    context: meta?.context ? { ...meta.context } : null,
    ...Object.fromEntries(usageKeys.map((key) => [key, meta?.usage?.[key] ?? null])),
    toolCalls,
  };
}

function compositionOf(reader, run) {
  if (!run?.contextSnapshotId) return null;
  try {
    const result = reader.forRun(run);
    if (
      result.runId === run.id &&
      result.snapshotId === run.contextSnapshotId &&
      validComposition(result.composition)
    ) {
      return { ...result.composition };
    }
  } catch {
    /* Missing snapshots do not invalidate transcript statistics. */
  }
  return null;
}

function currentContext(coordinator, session, last, lastTurn, boundary) {
  const usage = coordinator.getRuntimeContext(session, { measurementOnly: true })?.contextUsage;
  if (
    session.runtimeSessionId &&
    usage?.runtimeSessionId === session.runtimeSessionId &&
    (!boundary || usage.observedAt >= boundary.occurredAt) &&
    (!lastTurn?.context || usage.observedAt >= lastTurn.at)
  ) {
    const current = {
      usedTokens: usage.usedTokens,
      windowTokens: usage.contextWindow,
      quality: usage.quality,
    };
    if (context(current)) return current;
  }
  // A reply from a retired thread or before a compaction is historical only.
  const thread = last?.terminal.runtimeRef?.sessionId ?? last?.run.runtimeSessionRef?.sessionId;
  if (
    !last ||
    (thread && thread !== session.runtimeSessionId) ||
    (boundary && boundary.seq > last.terminal.seq)
  )
    return null;
  return lastTurn.context;
}

function sessionDetails(deps, { profileId, sessionId, runId }) {
  const { chatSessionStore, transcriptStore, contextBreakdownReader, coordinator } = deps;
  const session = findProfileSession(chatSessionStore, profileId, sessionId);
  if (session?.id !== sessionId || !visible(deps, session, profileId)) missing();
  const { withoutLegacyCompactionDuplicates } = require("./chat-service-controller");
  const { isComposioWatchContinuation } = require("./condition-watch-protocol");
  const events = readEvents(transcriptStore, profileId, sessionId);
  const runs = new Map(),
    tools = new Map(),
    finished = new Map();
  const counts = { userMessages: 0, replies: 0, toolCalls: 0, compactions: 0 };
  let boundary;
  for (const event of withoutLegacyCompactionDuplicates(events)) {
    if (
      event.sessionId !== sessionId ||
      (event.profileId !== undefined && event.profileId !== profileId)
    )
      continue;
    const { kind, content, runId: key } = event;
    if (key !== null && !runs.has(key)) {
      const run = ownedRun(deps, session, key, events);
      runs.set(key, run ? { run, toolCalls: 0 } : null);
    }
    const item = runs.get(key);
    if (key !== null && !item) continue;
    if (
      kind === "status" &&
      content.transcriptType === "context.native.compacted" &&
      event.contextExcluded
    ) {
      counts.compactions++;
      boundary = event;
      continue;
    }
    if (kind === "status" && content.transcriptType === "context.renewed") boundary = event;
    if (item?.run.source === "compaction") continue;
    if (
      kind === "user" &&
      content.transcriptType !== "chat.context.resumed" &&
      !isComposioWatchContinuation(content)
    ) {
      counts.userMessages++;
      if (item) item.inputAt ??= event.occurredAt;
    } else if (
      kind === "assistant" &&
      content.phase !== "commentary" &&
      content.transcriptType !== "ui.text.boundary"
    ) {
      if (!item?.replied) counts.replies++;
      if (item) item.replied = true;
    } else if (kind === "tool_call") {
      const tool = content.tool?.name ?? content.toolName ?? content.name ?? content.method;
      counts.toolCalls++;
      if (item) item.toolCalls++;
      if (name(tool)) tools.set(tool, (tools.get(tool) ?? 0) + 1);
    } else if (
      item &&
      ["status", "error"].includes(kind) &&
      content.transcriptType === "terminal"
    ) {
      item.terminal = event;
      finished.set(key, item);
    }
  }
  const recent = [...finished.values()].slice(-LIMIT);
  const turns = recent.map((item) => turnFor(deps, session, item));
  const selected = runId ?? turns.at(-1)?.runId ?? null;
  if (selected !== null && !turns.some((turn) => turn.runId === selected)) missing();
  const popular = [...tools]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOOL_LIMIT);
  const safe = safeNames(
    [...turns.map((t) => t.model), ...popular.map(([tool]) => tool)],
    deps.assertSecretSafe,
  );
  for (const turn of turns) if (!safe.has(turn.model)) turn.model = null;
  return {
    profileId,
    sessionId,
    updatedAt: session.updatedAt,
    runId: selected,
    turns,
    truncated: finished.size > LIMIT,
    turnOffset: finished.size - turns.length,
    counts,
    tools: popular.filter(([tool]) => safe.has(tool)).map(([name, count]) => ({ name, count })),
    current: currentContext(coordinator, session, recent.at(-1), turns.at(-1), boundary),
    composition: compositionOf(contextBreakdownReader, finished.get(selected)?.run),
  };
}

function readContextStats(deps, params) {
  try {
    const { profileId, sessionId, runId } = params;
    if (
      !id(profileId) ||
      !(sessionId === null ? runId === null : id(sessionId) && (runId === null || id(runId)))
    )
      missing();
    const result = sessionId === null ? sessionList(deps, profileId) : sessionDetails(deps, params);
    if (validContextStats(result)) return result;
  } catch (error) {
    if (error?.code === "EXTENSION_NOT_FOUND") missing();
  }
  throw serviceError("EXTENSION_UNAVAILABLE", "会话统计暂不可用");
}

module.exports = { readContextStats, validContextStats };
