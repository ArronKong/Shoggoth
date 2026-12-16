"use strict";

// Both clocks cover the whole generation, including a provider retry. Only
// newly produced model content refreshes the idle clock.
function startSummaryDeadline(
  parentSignal,
  { idleMs = 60_000, totalMs = 600_000, now = () => performance.now() } = {},
) {
  const controller = new AbortController();
  const signal = AbortSignal.any([parentSignal, controller.signal]);
  const expire = (timeoutKind, budgetMs) =>
    controller.abort(
      Object.assign(new Error("Summary generation timed out"), {
        code: "MODEL_ONLY_TIMEOUT",
        timeoutKind,
        budgetMs,
      }),
    );
  const startedAt = now();
  const total = setTimeout(() => expire("total", totalMs), totalMs);
  let lastProgress = startedAt,
    closed = false;
  function checkIdle() {
    if (closed || signal.aborted) return;
    const left = idleMs - (now() - lastProgress);
    if (left <= 0) {
      expire("idle", idleMs);
      return;
    }
    idle = setTimeout(checkIdle, Math.ceil(left));
    idle.unref();
  }
  let idle = setTimeout(checkIdle, idleMs);
  total.unref();
  idle.unref();
  const progress = () => {
    if (!closed && !signal.aborted) lastProgress = now();
  };
  let longestText = 0;
  return {
    signal,
    progress,
    remainingMs() {
      const current = now();
      return closed || signal.aborted
        ? 0
        : Math.max(0, Math.min(startedAt + totalMs, lastProgress + idleMs) - current);
    },
    observeText(text) {
      if (typeof text === "string" && text.length > longestText) {
        longestText = text.length;
        progress();
      }
    },
    beginAttempt() {
      longestText = 0;
    },
    close() {
      closed = true;
      clearTimeout(idle);
      clearTimeout(total);
    },
  };
}

async function waitForMaintenance(promise, signal) {
  if (!signal) return promise;
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([promise, interrupted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

module.exports = { startSummaryDeadline, waitForMaintenance };
