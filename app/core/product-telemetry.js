"use strict";

const { randomUUID, createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const {
  LIMITS,
  catalog,
  DAILY_EVENT,
  STEP_EVENT,
  getUtcDay,
  isEligibleBuild,
  telemetryTier,
  createActivityEvent,
  createTelemetryEvent,
  createConnectorUsageEvent,
  validateTelemetryEvent,
  validateTelemetrySignal,
  projectConnectorCallCounts,
  projectInspirationCounts,
  MCP_CALL_FIELDS,
} = require("./product-telemetry-schema");
const {
  STATE_VERSION,
  PAUSE_REASONS,
  createProductTelemetryStore,
} = require("./product-telemetry-store");
const { createPostHogTransport } = require("./product-telemetry-posthog");

const SYSTEM_CLOCK = {
  now: Date.now,
  monotonic: () => performance.now(),
  setTimeout,
  clearTimeout,
};
const emptyDetail = () => ({ lastSealedDay: null, draft: null, steps: [], pendingChats: [] });
const queueRow = (event) => ({
  event,
  attemptsTotal: 0,
  attemptDay: null,
  attemptsToday: 0,
  nextAttemptAt: 0,
});
const tierOf = (row) => telemetryTier(row.event.event);
const isFresh = (event, now) => now - Date.parse(event.timestamp) < LIMITS.ttlMs;

// The UI Host owns preferences, a single private state file and one sender.
// Signals carry only bounded statistics and never own or await business work.
function createProductTelemetry({
  statePath,
  configStore,
  clock = SYSTEM_CLOCK,
  transport,
  buildConfig,
  environmentOverride = null,
  mcpTelemetry,
  readInspirationCounts,
} = {}) {
  const build = Object.freeze({ ...buildConfig });
  const official = isEligibleBuild(build);
  const eligible = official && !environmentOverride;
  const monotonic = clock.monotonic || clock.now;
  const fingerprint = eligible
    ? createHash("sha256")
        .update(JSON.stringify([build.region, build.projectToken, build.revision]))
        .digest("hex")
    : null;
  let fault = null;
  let store = null;
  let state = null;
  let draft = null;
  let preferences = null;
  let closed = false;
  let basicEpoch = null;
  let detailedEpoch = null;
  let activeDay = null;
  let inspirationRead = null;
  const heldOff = new Set();
  const operations = new Map();
  let timer = null;
  let timerAt = Infinity;
  let checkpointTimer = null;
  let flight = null;
  let sender = null;

  function loadState() {
    if (store) return;
    store = createProductTelemetryStore(statePath);
    state = store.state;
    if (state && state.version < STATE_VERSION) {
      state = { ...state, version: STATE_VERSION, detail: { ...emptyDetail(), ...state.detail } };
    }
    draft = state?.detail.draft ?? null;
  }

  function clearTimer() {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    timerAt = Infinity;
  }

  function clearCheckpoint() {
    if (checkpointTimer !== null) clock.clearTimeout(checkpointTimer);
    checkpointTimer = null;
  }

  function syncEpochs() {
    const basic = eligible && !closed && !fault && preferences?.enabled && !heldOff.has("enabled");
    const detailed = basic && preferences.detailedEnabled && !heldOff.has("detailedEnabled");
    if (!basic) {
      basicEpoch = null;
      activeDay = null;
      clearTimer();
      flight?.controller.abort();
    } else basicEpoch ||= randomUUID();
    if (!detailed) {
      detailedEpoch = null;
      operations.clear();
      clearCheckpoint();
      if (flight?.tier && flight.tier !== "basic") flight.controller.abort();
    } else detailedEpoch ||= randomUUID();
  }

  function pause(code) {
    fault = code;
    try {
      mcpTelemetry?.stop();
    } catch {
      /* unavailable */
    }
    syncEpochs();
    draft = null;
    return false;
  }

  function commit(next) {
    try {
      store.write(next);
      state = next;
      return true;
    } catch {
      return pause("state_error");
    }
  }

  function purge(tier) {
    let bridgeCleared = true;
    try {
      mcpTelemetry?.clear();
    } catch {
      bridgeCleared = false;
    }
    try {
      loadState();
    } catch {
      return pause("state_error");
    }
    if (!assertStore()) return false;
    draft = null;
    if (!state) return bridgeCleared;
    const outbox = tier === "all" ? [] : state.outbox.filter((row) => tierOf(row) === "basic");
    const detail = state.detail;
    if (outbox.length === state.outbox.length && !detail.draft && !detail.pendingChats.length)
      return bridgeCleared;
    return (
      commit({ ...state, outbox, detail: { ...detail, draft: null, pendingChats: [] } }) &&
      bridgeCleared
    );
  }

  function refreshPreferences() {
    if (!eligible || closed || fault) return false;
    try {
      const result = configStore.getTelemetryPreferences();
      if (result.status === "missing" && !state && !preferences) return false;
      if (result.status !== "ok") {
        return pause(result.status === "missing" ? "config_missing_with_state" : "config_error");
      }
      preferences = result.needsMigration
        ? configStore.writeTelemetryPreferences()
        : result.preferences;
      syncEpochs();
      if (!preferences.enabled || heldOff.has("enabled")) {
        if (!purge("all")) return pause("state_error");
      } else if (!preferences.detailedEnabled || heldOff.has("detailedEnabled")) {
        if (!purge("detailed")) return pause("state_error");
      } else if (detailedEpoch && state) {
        try {
          mcpTelemetry?.renew();
        } catch {
          /* unavailable */
        }
      }
      return basicEpoch !== null;
    } catch {
      return pause("config_error");
    }
  }

  function assertStore() {
    try {
      store.assertCurrent();
      return true;
    } catch {
      return pause("state_error");
    }
  }

  function getSettings() {
    let saved;
    try {
      saved = configStore.getTelemetryPreferences().preferences;
    } catch {
      /* unavailable */
    }
    if (eligible && !fault && !closed) {
      refreshPreferences();
      if (basicEpoch) schedule();
    }
    return {
      available: !!saved && !closed,
      collectionAvailable: eligible && !closed && !fault,
      disabledReason: environmentOverride || (!official ? "build" : null),
      enabled: saved?.enabled ?? false,
      detailedEnabled: saved?.detailedEnabled ?? false,
      basicEpoch,
      detailedEpoch,
    };
  }

  // Close first in memory, then persist the preference. A restart with saved
  // false purges before sending. A re-enable also requires successful cleanup,
  // so a crash or failed cleanup cannot make discarded data eligible again.
  function setPreference(field, enabled) {
    const settings = getSettings();
    const respond = (error) => ({ error, settings: getSettings() });
    if (
      typeof enabled !== "boolean" ||
      !["enabled", "detailedEnabled"].includes(field) ||
      !settings.available ||
      environmentOverride ||
      (field === "detailedEnabled" && (!settings.enabled || heldOff.has("enabled")))
    ) {
      return respond("unavailable");
    }
    const tier = field === "enabled" ? "all" : "detailed";
    const wasOff = !settings[field] || heldOff.has(field);
    if (!enabled) {
      heldOff.add(field);
      syncEpochs();
    } else if (wasOff && !purge(tier)) {
      return respond("cleanup_pending");
    }
    try {
      preferences = configStore.writeTelemetryPreferences(field, enabled);
    } catch {
      if (!enabled) purge(tier);
      return respond(enabled ? "not_saved" : "paused_not_saved");
    }
    heldOff.delete(field);
    syncEpochs();
    if (!enabled && !purge(tier)) return respond("cleanup_pending");
    return respond(null);
  }

  function boundState(next) {
    const outbox = [...next.outbox];
    while (
      outbox.length > LIMITS.events ||
      Buffer.byteLength(JSON.stringify({ ...next, outbox })) > LIMITS.stateBytes
    ) {
      const oldestDetail = outbox.findIndex((row) => tierOf(row) !== "basic");
      if (oldestDetail === -1) return null;
      outbox.splice(oldestDetail, 1);
    }
    return { ...next, outbox };
  }

  function enqueue(next, event) {
    return boundState({ ...next, outbox: [...next.outbox, queueRow(event)] });
  }

  function prune(now) {
    if (!state) return true;
    const outbox = state.outbox.filter(
      (row) => isFresh(row.event, now) && row.attemptsTotal < LIMITS.attemptsTotal,
    );
    const detail = state.detail;
    const pendingChats = detail.pendingChats.filter((row) => now - row.startedAt < LIMITS.ttlMs);
    if (outbox.length === state.outbox.length && pendingChats.length === detail.pendingChats.length)
      return true;
    return commit({ ...state, outbox, detail: { ...detail, pendingChats } });
  }

  function sealDay(now, day) {
    let usage;
    if (detailedEpoch && state && mcpTelemetry) {
      const previous = getUtcDay(now - 86_400_000);
      const reportDay = draft?.properties.report_day < day ? draft.properties.report_day : previous;
      if (
        reportDay > (state.detail.lastSealedDay || "") &&
        (!draft || draft.properties.report_day === reportDay)
      ) {
        const snapshot = mcpTelemetry.readDay(reportDay);
        const counts = Object.fromEntries(
          MCP_CALL_FIELDS.filter(
            (key) =>
              Number.isInteger(snapshot?.[key]) &&
              snapshot[key] > 0 &&
              snapshot[key] <= LIMITS.count,
          ).map((key) => [key, snapshot[key]]),
        );
        const connectorCounts = projectConnectorCallCounts(snapshot?.connectorCallCounts);
        if (Object.keys(connectorCounts).length)
          usage = createConnectorUsageEvent(reportDay, randomUUID(), connectorCounts);
        if (
          Object.keys(counts).length &&
          (!draft || draft.properties.catalog_version === catalog.version)
        ) {
          const current =
            draft ||
            createTelemetryEvent(
              DAILY_EVENT,
              {
                distinctId: state.distinctId,
                uuid: randomUUID(),
                nowMs: Date.parse(reportDay),
                build,
              },
              { catalog_version: catalog.version },
            );
          const merged = { ...current, properties: { ...current.properties, ...counts } };
          if (validateTelemetryEvent(merged)) draft = merged;
        }
      }
    }
    if ((!draft || draft.properties.report_day >= day) && !usage) return true;
    const reportDay = (draft || usage).properties.report_day;
    let next = { ...state, detail: { ...state.detail, draft: null, lastSealedDay: reportDay } };
    for (const event of [draft, usage]) {
      if (event && isFresh(event, now)) next = enqueue(next, event) ?? next;
    }
    if (!commit(next)) return false;
    draft = null;
    clearCheckpoint();
    return true;
  }

  function checkpoint() {
    clearCheckpoint();
    if (!detailedEpoch || !draft || draft === state.detail.draft) return true;
    if (!refreshPreferences() || !detailedEpoch || !draft) return false;
    const now = clock.now();
    const day = getUtcDay(now);
    if (!day || !sealDay(now, day)) return false;
    return !draft || commit({ ...state, detail: { ...state.detail, draft } });
  }

  function schedule(delay = LIMITS.flushMs) {
    if (!basicEpoch || closed) return;
    const at = clock.now() + delay;
    if (timer !== null && timerAt <= at) return;
    clearTimer();
    timerAt = at;
    timer = clock.setTimeout(() => {
      timer = null;
      timerAt = Infinity;
      return flush();
    }, delay);
    timer?.unref?.();
  }

  function scheduleNext() {
    let delay = LIMITS.flushMs;
    if (state && !state.pausedReason) {
      const now = clock.now();
      const day = getUtcDay(now);
      for (const row of state.outbox) {
        if (
          row.attemptDay &&
          (row.attemptDay > day ||
            (row.attemptDay === day && row.attemptsToday >= LIMITS.attemptsPerDay))
        )
          continue;
        if (row.nextAttemptAt > now) delay = Math.min(delay, row.nextAttemptAt - now);
      }
    }
    schedule(Math.max(1, delay));
  }

  async function sampleInspirationCounts(day) {
    const epoch = detailedEpoch;
    if (
      !readInspirationCounts ||
      !epoch ||
      (state.detail.lastSealedDay && day <= state.detail.lastSealedDay) ||
      (draft &&
        (draft.properties.observed_inspiration ||
          draft.properties.catalog_version !== catalog.version ||
          draft.properties.app_version !== build.appVersion)) ||
      (inspirationRead?.day === day && inspirationRead.epoch === epoch)
    )
      return;
    const read = { day, epoch };
    inspirationRead = read;
    try {
      const counts = await readInspirationCounts();
      if (
        epoch !== detailedEpoch ||
        day !== getUtcDay(clock.now()) ||
        !refreshPreferences() ||
        epoch !== detailedEpoch
      )
        return;
      const values = projectInspirationCounts(counts);
      if (values) recordDetail("configuration_snapshot", { dimension: "inspiration", values });
    } catch {
      /* The owner may be starting up. Retry on later foreground activity. */
    } finally {
      if (inspirationRead === read) inspirationRead = null;
    }
  }

  function recordActivity(...args) {
    if (args.length !== 0 || !refreshPreferences() || !assertStore()) return false;
    const now = clock.now();
    const day = getUtcDay(now);
    if (!day || !prune(now) || !sealDay(now, day)) return false;
    if (state && day <= state.lastActiveDay) {
      if (day === state.lastActiveDay) {
        activeDay = day;
        void sampleInspirationCounts(day);
      }
      return false;
    }
    const distinctId = state?.distinctId || randomUUID();
    const event = createActivityEvent({ distinctId, uuid: randomUUID(), nowMs: now, build });
    const next = enqueue(
      {
        version: STATE_VERSION,
        distinctId,
        lastActiveDay: day,
        transportFingerprint: fingerprint,
        pausedReason: state?.pausedReason || null,
        detail: state?.detail ?? emptyDetail(),
        outbox: state?.outbox ?? [],
      },
      event,
    );
    if (!next || !commit(next)) return false;
    activeDay = day;
    if (detailedEpoch) {
      try {
        mcpTelemetry?.renew();
      } catch {
        /* unavailable */
      }
    }
    void sampleInspirationCounts(day);
    schedule(LIMITS.firstFlushMs);
    return true;
  }

  function bump(properties, key) {
    if ((properties[key] || 0) < LIMITS.count) properties[key] = (properties[key] || 0) + 1;
    else properties.counts_capped = true;
  }

  function include(properties, key, value) {
    const values = [...new Set([...(properties[key] || []), value])].sort();
    if (values.length > LIMITS.list) properties[key + "_truncated"] = true;
    properties[key] = values.slice(0, LIMITS.list);
  }

  function enqueueStep(next, step, now) {
    if (next.detail.steps.includes(step)) return null;
    const event = createTelemetryEvent(
      STEP_EVENT,
      {
        distinctId: next.distinctId,
        uuid: randomUUID(),
        nowMs: now,
        build,
      },
      { step },
    );
    return enqueue(
      { ...next, detail: { ...next.detail, steps: [...next.detail.steps, step] } },
      event,
    );
  }

  function recordStep(step, now) {
    if (state.detail.steps.includes(step) || !prune(now)) return false;
    const next = enqueueStep(state, step, now);
    if (!next || !commit(next)) return false;
    schedule(LIMITS.firstFlushMs);
    return true;
  }

  function recordDetail(kind, payload) {
    const now = clock.now();
    const day = getUtcDay(now);
    if (
      !state ||
      !day ||
      day < state.lastActiveDay ||
      (kind !== "feature_end" && day !== activeDay)
    )
      return false;
    if (kind === "onboarding_step") {
      // The first chat step is derived only from a matched successful turn.
      return payload.step !== "first_chat_succeeded" && recordStep(payload.step, now);
    }
    if (
      !sealDay(now, day) ||
      (state.detail.lastSealedDay && day <= state.detail.lastSealedDay) ||
      (draft && day < draft.properties.report_day)
    )
      return false;
    const current =
      draft ||
      createTelemetryEvent(
        DAILY_EVENT,
        {
          distinctId: state.distinctId,
          uuid: randomUUID(),
          nowMs: now,
          build,
        },
        { catalog_version: catalog.version },
      );
    const properties = { ...current.properties };
    // A v2 draft from an upgrade day remains valid in its original format.
    const supportsBreakdown = properties.catalog_version === catalog.version;
    let pendingChats = state.detail.pendingChats;
    let startedOperation;
    let finishedOperation;
    let firstChat = false;
    if (kind === "completed_background_task_opened") {
      if (!supportsBreakdown || properties.opened_completed_background_task) return false;
      properties.opened_completed_background_task = true;
    } else if (kind === "page_used") {
      const key = "used_" + payload.page;
      if (properties[key]) return false;
      properties[key] = true;
    } else if (kind === "configuration_snapshot") {
      const key = "observed_" + payload.dimension;
      if (properties[key]) return false;
      Object.assign(properties, JSON.parse(JSON.stringify(payload.values)), { [key]: true });
    } else if (kind === "feature_start") {
      if (
        operations.has(payload.operationId) ||
        pendingChats.some((row) => row.operationId === payload.operationId)
      )
        return false;
      if (payload.feature === "chat_send" && payload.backendType === "shoggoth") {
        if (pendingChats.length >= LIMITS.pending) return false;
        pendingChats = [...pendingChats, { operationId: payload.operationId, startedAt: now }];
      }
      if (operations.size >= LIMITS.pending) {
        const at = monotonic();
        for (const [id, operation] of operations) {
          if (operation.finished || at - operation.at >= LIMITS.ttlMs) {
            operations.delete(id);
            break;
          }
        }
        if (operations.size >= LIMITS.pending) return false;
      }
      startedOperation = { at: monotonic(), feature: payload.feature, finished: false };
      bump(properties, payload.feature + "_attempt_count");
      include(properties, "used_backend_types", payload.backendType);
    } else if (kind === "feature_end") {
      const operation = operations.get(payload.operationId);
      const pending = pendingChats.find((row) => row.operationId === payload.operationId);
      if (operation?.finished || (!operation && !pending)) return false;
      if (pending && (now < pending.startedAt || now - pending.startedAt >= LIMITS.ttlMs))
        return false;
      const feature = operation?.feature ?? "chat_send";
      // The monotonic start time is valid only within the original process.
      if (operation) {
        const elapsed = monotonic() - operation.at;
        if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= LIMITS.ttlMs) return false;
        const bucket =
          catalog.durationBuckets[
            [1000, 5000, 30_000, 120_000].filter((limit) => elapsed >= limit).length
          ];
        bump(properties, feature + "_duration_" + bucket + "_count");
        finishedOperation = operation;
      }
      if (pending) pendingChats = pendingChats.filter((row) => row !== pending);
      bump(properties, feature + "_" + payload.outcome + "_count");
      if (payload.errorKind) {
        bump(properties, "error_" + payload.errorKind + "_count");
        if (supportsBreakdown && catalog.errorBreakdownFeatures.includes(feature)) {
          bump(properties, feature + "_error_" + payload.errorKind + "_count");
        }
      }
      firstChat = feature === "chat_send" && payload.outcome === "success";
      if (firstChat) {
        const {
          runtimeType = "unknown",
          providerId = "unknown",
          modelId = "unknown",
        } = payload.usage || {};
        include(properties, "used_runtime_types", runtimeType);
        include(properties, "used_provider_ids", providerId);
        include(properties, "used_model_ids", modelId);
        bump(
          properties,
          modelId === "unknown" ? "model_resolution_unknown_count" : "model_resolution_known_count",
        );
      }
    }
    const next = { ...current, properties };
    if (Buffer.byteLength(JSON.stringify(next)) > LIMITS.eventBytes) return false;
    const persistChat = pendingChats !== state.detail.pendingChats;
    if (persistChat) {
      // The attempt or outcome and its recovery record must survive together.
      const saved = { ...state, detail: { ...state.detail, draft: next, pendingChats } };
      const withStep = firstChat ? enqueueStep(saved, "first_chat_succeeded", now) : null;
      const bounded = withStep ?? boundState(saved);
      if (!bounded || !commit(bounded)) return false;
      clearCheckpoint();
      if (withStep) schedule(LIMITS.firstFlushMs);
    }
    if (startedOperation) operations.set(payload.operationId, startedOperation);
    if (finishedOperation) finishedOperation.finished = true;
    draft = next;
    if (!persistChat && checkpointTimer === null) {
      checkpointTimer = clock.setTimeout(checkpoint, LIMITS.checkpointMs);
      checkpointTimer?.unref?.();
    }
    if (firstChat && !persistChat) recordStep("first_chat_succeeded", now);
    return true;
  }

  function recordSignal(signal) {
    if (!validateTelemetrySignal(signal)) return false;
    if (signal.kind === "activity")
      return signal.collectionEpoch === basicEpoch && recordActivity();
    return (
      signal.collectionEpoch === detailedEpoch &&
      refreshPreferences() &&
      signal.collectionEpoch === detailedEpoch &&
      recordDetail(signal.kind, signal.payload)
    );
  }

  async function dispatch(currentFlight) {
    if (!refreshPreferences() || !assertStore()) return false;
    const now = clock.now();
    const day = getUtcDay(now);
    if (!day || !prune(now) || !sealDay(now, day) || !state || state.pausedReason) return false;
    const ready = state.outbox.filter(
      (row) =>
        Date.parse(row.event.timestamp) <= now &&
        row.nextAttemptAt <= now &&
        (!row.attemptDay || row.attemptDay <= day) &&
        (row.attemptDay !== day || row.attemptsToday < LIMITS.attemptsPerDay),
    );
    const tier = ["basic", "detailed", "anonymous"].find((candidate) =>
      ready.some((row) => tierOf(row) === candidate),
    );
    if (!tier) return false;
    const epochForTier = () => (tier === "basic" ? basicEpoch : detailedEpoch);
    const epoch = epochForTier();
    if (!epoch) return false;
    const rows = ready
      .filter((row) => tierOf(row) === tier)
      .slice(0, tier === "anonymous" ? 1 : LIMITS.batch);
    if (!rows.length) return false;
    currentFlight.tier = tier;
    if (!rows.every((row) => validateTelemetryEvent(row.event))) return pause("state_error");
    const ids = new Set(rows.map((row) => row.event.uuid));
    const outbox = state.outbox.map((row) => {
      if (!ids.has(row.event.uuid)) return row;
      const attemptsToday = row.attemptDay === day ? row.attemptsToday + 1 : 1;
      const base = Math.min(LIMITS.retryMaxMs, LIMITS.retryMinMs * 2 ** (attemptsToday - 1));
      const delay = Math.min(LIMITS.retryMaxMs, Math.ceil(base * (1 + Math.random())));
      return {
        ...row,
        attemptsTotal: row.attemptsTotal + 1,
        attemptDay: day,
        attemptsToday,
        nextAttemptAt: now + delay,
      };
    });
    // Persist consumed retry budget before dispatch. Recheck both preferences
    // and the captured epoch so a revoked batch can never resume after toggling.
    const allowed = () =>
      !currentFlight.controller.signal.aborted && refreshPreferences() && epoch === epochForTier();
    if (!commit({ ...state, outbox }) || !allowed()) return false;
    const events = rows.map((row) => JSON.parse(JSON.stringify(row.event)));
    let result;
    try {
      result = await sender.sendBatch(events, { signal: currentFlight.controller.signal });
    } catch {
      result = { kind: "retry" };
    }
    if (!allowed() || !assertStore() || result?.kind === "canceled") return false;
    if (result?.kind === "ok") {
      return commit({ ...state, outbox: state.outbox.filter((row) => !ids.has(row.event.uuid)) });
    }
    if (result?.kind === "retry") {
      const retryAfter = Number.isFinite(result.retryAfterMs)
        ? Math.min(LIMITS.retryMaxMs, Math.max(0, result.retryAfterMs))
        : 0;
      if (retryAfter > 0)
        return commit({
          ...state,
          outbox: state.outbox.map((row) =>
            ids.has(row.event.uuid)
              ? { ...row, nextAttemptAt: Math.max(row.nextAttemptAt, clock.now() + retryAfter) }
              : row,
          ),
        });
      return false;
    }
    const code =
      result?.kind === "pause" && result.code !== null && PAUSE_REASONS.has(result.code)
        ? result.code
        : "protocol_error";
    return commit({ ...state, pausedReason: code });
  }

  function flush() {
    if (flight) return flight.promise;
    if (!eligible || closed || fault) return Promise.resolve(false);
    clearTimer();
    const current = { controller: new AbortController(), promise: null, tier: null };
    flight = current;
    current.promise = Promise.resolve()
      .then(() => dispatch(current))
      .catch(() => pause("state_error"))
      .finally(() => {
        if (flight === current) flight = null;
        scheduleNext();
      });
    return current.promise;
  }

  function close() {
    if (closed) return;
    checkpoint();
    closed = true;
    try {
      mcpTelemetry?.stop();
    } catch {
      /* unavailable */
    }
    syncEpochs();
    draft = null;
  }

  if (environmentOverride) {
    // Clear an earlier eligible session before any sender or replay timer exists.
    purge("all");
  } else if (!eligible) {
    try {
      mcpTelemetry?.clear();
    } catch {
      /* unavailable */
    }
  } else {
    try {
      loadState();
      sender =
        transport ||
        createPostHogTransport({ projectToken: build.projectToken, region: build.region });
      if (typeof sender.sendBatch !== "function") pause("transport_error");
      else if (
        refreshPreferences() &&
        (!state ||
          state.transportFingerprint === fingerprint ||
          commit({ ...state, transportFingerprint: fingerprint, pausedReason: null }))
      )
        schedule();
    } catch {
      pause("state_error");
    }
  }

  return {
    recordActivity,
    recordSignal,
    getSettings,
    setPreference,
    flush,
    close,
    getStatus: () => ({
      collecting: basicEpoch !== null,
      closed,
      pausedReason:
        fault ||
        environmentOverride ||
        (eligible ? (state?.pausedReason ?? null) : "build_disabled"),
      queuedEvents: state?.outbox.length || 0,
      inFlight: Boolean(flight),
    }),
  };
}

module.exports = { createProductTelemetry };
