"use strict";

// Receipts summarize confirmed Service results, never assistant text or input.
// This small per-turn view cannot authorize a write. Domain stores remain the
// authority after restart and for any later turn.
const mutations = new Set([
  "cron_create",
  "cron_update",
  "cron_set_enabled",
  "cron_delete",
  "watch_prepare",
  "watch_create",
  "watch_update",
  "watch_set_enabled",
  "watch_delete",
]);
const reads = new Set(["watch_list", "cron_list"]);
const uncertain = new Set([
  "MCP_TOOL_COMMIT_UNCERTAIN",
  "MCP_TOOL_UNAVAILABLE",
  "MCP_TOOL_RESPONSE_INVALID",
  "MCP_TOOL_RESPONSE_TOO_LARGE",
  "MCP_TOOL_STATE_CONFLICT",
  "WATCH_CANCELED",
  "WATCH_CONFLICT",
  "WATCH_UNAVAILABLE",
]);
const denied = new Set([
  "MCP_TOOL_FORBIDDEN",
  "TOOL_FORBIDDEN",
  "WATCH_ACCESS_DENIED",
  "WATCH_SOURCE_DENIED",
]);
function receipt(tool, result) {
  const task = result?.watch ?? result?.followUp ?? result?.job;
  const id = task?.id ?? result?.setupId ?? result?.jobId ?? result?.watchId;
  let state = "verify";
  if (tool === "watch_prepare" && result?.setupId) {
    if (result.state === "canceled") state = "canceled";
    if (result.state === "pending")
      state = result.needsConfirmation ? "pending_confirmation" : "pending_setup";
  } else if (tool === "watch_delete" || tool === "cron_delete") {
    if (result?.deleted === true || result?.removed === true) state = "canceled";
  } else if (id && result.job && typeof task.enabled === "boolean") {
    state = result.delivery?.unavailable ? "needs_attention" : task.enabled ? "active" : "paused";
  } else if (id && (result.watch || result.followUp)) {
    if (task.target?.unavailable || task.eventDelivery?.status === "receiver_unavailable")
      state = "needs_attention";
    else if (
      ["enabled", "waiting", "running", "checking", "processing", "executing"].includes(task.state)
    )
      state = "active";
    else if (task.state === "setup") state = "pending_setup";
    else if (
      [
        "draft",
        "paused",
        "finishing",
        "completed",
        "canceled",
        "needs_attention",
        "awaiting_user",
        "expired",
        "failed",
        "recovering",
      ].includes(task.state)
    )
      state = task.state;
  }
  return { tool, state, ...(typeof id === "string" && id.length <= 128 ? { id } : {}) };
}

class TurnTaskOutcomes {
  #turns = new Map();

  async call(scope, tool, callId, perform) {
    if (!mutations.has(tool) && !reads.has(tool)) return perform();
    const key = JSON.stringify([scope.profileId, scope.source, scope.sourceId, scope.id]);
    const read = reads.has(tool);
    const record = (value) => {
      let entries = this.#turns.get(key);
      if (!entries) {
        if (this.#turns.size >= 128) this.#turns.delete(this.#turns.keys().next().value);
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        this.#turns.set(key, (entries = new Map()));
      }
      const attempt = tool + "/" + callId;
      if (value.id) entries.delete(attempt);
      const id = value.id ? tool.split("_")[0] + "/" + value.id : attempt;
      entries.delete(id);
      entries.set(id, value);
      if (entries.size > 16) entries.delete(entries.keys().next().value);
    };
    let result;
    try {
      result = await perform();
    } catch (error) {
      if (!read) {
        let code;
        try {
          code = Object.getOwnPropertyDescriptor(error ?? {}, "code")?.value;
        } catch {
          /* unverifiable */
        }
        const state = denied.has(code)
          ? "needs_access"
          : code === "MCP_TOOL_CONFIRMATION_REQUIRED" || code === "WATCH_SETUP_CONFIRM"
            ? "pending_confirmation"
            : !code || uncertain.has(code)
              ? "verify"
              : "failed";
        record({ tool, state });
      }
      throw error;
    }
    if (!read) record(receipt(tool, result));
    const entries = this.#turns.get(key);
    // Preserve single-operation contracts including deletion acknowledgements.
    if (
      !entries ||
      (!read && entries.size === 1) ||
      !result ||
      typeof result !== "object" ||
      Array.isArray(result)
    )
      return result;
    const recent = [...entries.values()].map((item) =>
      item.tool.split("_")[0] === tool.split("_")[0]
        ? { ...item }
        : { tool: item.tool, state: item.state },
    );
    return { ...result, turnReceipts: recent };
  }
}
function confirmedSchedule(run, session, { productStore, transcriptStore, cronStore }) {
  const prefix = "shoggoth:chat-send:";
  if (
    run?.source !== "chat" ||
    run.sourceId !== session.sessionKey ||
    run.profileId !== session.profileId ||
    run.workspace !== session.workspace ||
    !run.idempotencyKey?.startsWith(prefix) ||
    !Number.isSafeInteger(run.startedAt) ||
    !Number.isSafeInteger(run.finishedAt)
  )
    return false;
  try {
    const operationId = run.idempotencyKey.slice(prefix.length);
    const eventId = require("./transcript-store").transcriptEventId("chat-user", operationId);
    const user = transcriptStore.getEvent(run.profileId, session.id, eventId);
    if (
      user?.kind !== "user" ||
      user.runId !== run.id ||
      user.content?.operationId !== operationId ||
      user.contextExcluded ||
      user.content.redacted ||
      user.content.inputOrigin === "system"
    )
      return false;
    return productStore.chatScheduleReceipts(run.profileId, run.id).some((row) => {
      if (row.createdAt < run.startedAt || row.createdAt > run.finishedAt) return false;
      const op = cronStore.getOperation(row.operationId);
      if (
        op?.kind !== "create_job" ||
        op.createdAt !== row.createdAt ||
        op.result?.profileId !== run.profileId
      )
        return false;
      const job = cronStore.getJob(op.result.id);
      return job?.profileId === run.profileId && job.createdAt === row.createdAt;
    });
  } catch {
    return false;
  }
}
module.exports = { TurnTaskOutcomes, receipt, confirmedSchedule, mutations, reads };
