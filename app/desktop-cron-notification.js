"use strict";

const { createHash } = require("node:crypto");
const { RETENTION } = require("./agent-service/notification-coordination");

const id = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 1024 &&
  value.isWellFormed() &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
  !/[\u0000-\u001f\u007f]/u.test(value);
const at = (value) => Number.isSafeInteger(value) && value > 0;
const digest = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// The renderer supplies a wake-up hint. Only the backend can identify a
// completed occurrence and supply the content and destination of its alert.
async function currentJob(backend, jobId) {
  if (typeof backend.getCronJob === "function") return backend.getCronJob(jobId);
  // Match the management list's partial-backend semantics. An offline Hermes
  // profile must not invalidate a verified result from another profile.
  const rows = await backend.getCronJobs();
  const matches = rows.filter((job) => job.id === jobId && job.backendId === backend.id);
  return matches.length === 1 ? matches[0] : null;
}

function createDesktopCronNotification({ now = Date.now } = {}) {
  const claimed = new Map();
  return async ({ registry, target, lastRunAt, current, show }) => {
    const { backendId, jobId } = target ?? {};
    if (
      target?.kind !== "cron" ||
      !id(backendId) ||
      !id(jobId) ||
      (lastRunAt !== undefined && !at(lastRunAt))
    )
      return false;
    const backend = registry?.getBackend(backendId);
    if (!backend || backend.id !== backendId) return false;
    const live = () => current() && registry.getBackend(backendId) === backend;
    try {
      const job = await currentJob(backend, jobId);
      if (
        !live() ||
        job?.id !== jobId ||
        job.backendId !== backendId ||
        !at(job.lastRunAt) ||
        (lastRunAt !== undefined && job.lastRunAt !== lastRunAt) ||
        job.deliveryTarget === "group" ||
        (job.outputDisposition != null && job.outputDisposition !== "deliver") ||
        /^(?:running|queued|pending|starting|in_progress|waiting_approval|waiting_input)$/iu.test(
          job.lastStatus,
        )
      )
        return false;
      const receipt = digest([
        process.getuid?.() ?? null,
        backendId,
        job.agentId ?? null,
        job.ownerProfileId ?? null,
        job.runtimeAccountId ?? null,
        jobId,
        job.lastRunAt,
        "cron_completed",
      ]);
      const time = now();
      for (const [key, when] of claimed)
        if (when + RETENTION < time || when > time) claimed.delete(key);
      if (claimed.has(receipt)) return false;
      if (claimed.size >= 8192) claimed.delete(claimed.keys().next().value);
      claimed.set(receipt, time);
      try {
        const result = await registry.claimDesktopCron(receipt);
        if (result?.accepted !== true) return false;
      } catch (error) {
        // A legacy or unavailable Service cannot display a second popup.
        // Preserve the desktop-only path, with its once-per-process guard.
        if (error?.code === "CHAT_RESPONSE_INVALID") return false;
      }
      if (!live()) return false;
      const name = ((typeof job.name === "string" && job.name) || jobId)
        .replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ")
        .slice(0, 180);
      const status = /^[a-z][a-z_ -]{0,35}$/iu.test(job.lastStatus ?? "") ? job.lastStatus : "";
      show({ kind: "cron", backendId, jobId }, name, status);
      return true;
    } catch {
      return false;
    }
  };
}

module.exports = { createDesktopCronNotification };
