"use strict";

const { digest, fail } = require("./condition-watch-protocol");
const { readPullHead, readPullReview, pullUrl } = require("./follow-up-github");

// Each GitHub GET is itself capped at 1 MiB. Local tools are metadata,
// a bounded UTF-8 read and hashing. Charge before dispatch, even on failure.
const LIMITS = Object.freeze({
  callsPerPhase: 8,
  timeoutMs: 20_000,
  calls: 512,
  wakes: 192,
  reviews: 32,
  versions: 512,
  hourlyGithub: 54,
});
const plans = Object.freeze({
  github_pr: Object.freeze(["github.head", "github.checks", "github.status", "github.diff"]),
  workspace_file: Object.freeze(["file.metadata", "file.read", "file.hash"]),
});
const isInvestigation = (source) => Object.hasOwn(plans, source.kind);
const stale = () => fail("WATCH_VERSION_CHANGED");

// Check the author's full message as well as the quoted excerpt. A model
// could otherwise truncate a path, URL or check name at either end.
function literal(text, value) {
  if (!value) return false;
  for (let start = text.indexOf(value); start !== -1; start = text.indexOf(value, start + 1)) {
    if (start && !/[\s("'\x60‘“（「『【，、。；：,:]/u.test(text[start - 1])) continue;
    const tail = text.slice(start + value.length);
    if (!tail || /^(?:[\s)"'\x60’”）」』】，、。；：！？,;!?]|\.(?:\s|$))/u.test(tail)) return true;
  }
  return false;
}

function authorizedInvestigation(source, excerpts, previous) {
  const all = (test) =>
    excerpts.some(({ quote, text }) => text.includes(quote) && test(quote) && test(text));
  if (source.kind === "workspace_file") {
    if (!all((text) => literal(text, source.path))) return false;
    if (previous?.kind !== source.kind || previous.mode === source.mode) return true;
    return all((text) =>
      (source.mode === "diagnose"
        ? /诊断|排查|分析|\bdiagnos(?:e|is)\b/iu
        : /提取|摘取|抽取|\bextract\b/iu
      ).test(text),
    );
  }
  const url = pullUrl(source);
  if (!all((text) => literal(text.toLowerCase(), url) || literal(text.toLowerCase(), url + "/")))
    return false;
  if (
    source.comparePath &&
    !all((text) => {
      const prose = text.replace(/https?:\/\/[^\s<>"'\x60，。；！？（）【】]+/giu, " ");
      return (
        literal(prose, source.comparePath) &&
        /对照|对比|比对|参照|结合|核对|\b(?:compare|cross-check|check against)\b/iu.test(prose) &&
        !/不要|不用|不得|禁止|别读|不允许|\b(?:never|not|without|don't)\b/iu.test(prose)
      );
    })
  )
    return false;
  return source.requiredChecks.every((name) =>
    all((text) =>
      literal(text.replace(/https?:\/\/[^\s<>"'\x60，。；！？（）【】]+/giu, " "), name),
    ),
  );
}

function freeze(value) {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

function observation(previous, now, subject, reason, evidence = null) {
  const checkpoint = { observedAt: now, ...subject, submitted: previous?.submitted ?? [] };
  if (
    evidence &&
    (previous?.pendingVersion === evidence.version ||
      checkpoint.submitted.includes(evidence.version))
  ) {
    reason = "already_observed";
    evidence = null;
  }
  if (evidence) checkpoint.pendingVersion = evidence.version;
  else if (reason === "already_observed")
    checkpoint.pendingVersion = previous?.pendingVersion ?? null;
  return {
    checkpoint,
    reason,
    outcome: evidence ? "hit" : "no_change",
    ...(evidence && { evidence }),
  };
}

async function pull({ source, phase, previous, expected, now }, context) {
  const head = await readPullHead(source, context);
  const { sha, baseSha, state, url } = head;
  const subject = { sha, baseSha, baseline: { value: sha } };
  if (phase === "preview") {
    if (state !== "open") fail("WATCH_SOURCE_INVALID");
    return { binding: { url }, observedAt: now, value: sha, firstOutcome: "waiting_for_checks" };
  }
  if (phase === "observe") {
    if (state !== "open") return { ...observation(previous, now, subject, state), terminal: true };
    if (
      previous?.submitted?.includes(sha) ||
      (previous?.pendingVersion === sha && previous.baseSha === baseSha)
    )
      return observation(previous, now, subject, "already_observed");
    const review = await readPullReview(source, head, context);
    if (!review.ready) return observation(previous, now, subject, "waiting_for_checks");
    // A changed base invalidates a queued read, but never authorizes another
    // model call for a SHA that was already submitted.
    return observation({ ...previous, pendingVersion: null }, now, subject, "review_ready", {
      version: sha,
      baseSha,
      proof: digest(review),
    });
  }
  if (state !== "open" || sha !== expected.version || baseSha !== expected.baseSha) stale();
  if (phase === "publish") return true;
  const review = await readPullReview(source, head, context);
  if (
    !review.ready ||
    digest(review) !== expected.proof ||
    digest(await readPullHead(source, context)) !== digest(head)
  )
    stale();
  return { ...expected, checks: review.checks, diff: review.diff };
}

async function file({ source, phase, previous, expected, now }, context) {
  const { inspectFile, readStableFile } = require("./follow-up-file");
  const { binding, stamp, identity } = await inspectFile(source, context);
  if (phase === "preview")
    return { binding, identity, observedAt: now, firstOutcome: "waiting_for_stability" };
  if (identity && previous?.identity && identity !== previous.identity) fail("WATCH_SOURCE_DENIED");
  if (phase === "observe") {
    const subject = {
      identity: identity ?? previous?.identity ?? null,
      stamp,
      since: stamp && previous?.stamp === stamp ? previous.since : now,
    };
    if (!stamp || !Number.isSafeInteger(subject.since) || now < subject.since + 30_000)
      return observation(
        previous,
        now,
        subject,
        stamp ? "waiting_for_stability" : "waiting_for_file",
      );
    const { version } = await readStableFile(source, context, stamp);
    return observation(previous, now, { ...subject, baseline: { value: version } }, "file_ready", {
      version,
      stamp,
      mode: source.mode,
    });
  }
  if (!stamp || stamp !== expected.stamp) stale();
  const { version, text } = await readStableFile(source, context, stamp);
  if (expected.version !== version) stale();
  return phase === "publish" ? true : { ...expected, text };
}

// A PR is the trigger and the sole deduplication key. Bind the workspace
// during preview, then read content only once the exact checks are green.
// The journal contains hashes and identity only, never either source body.
async function compare(input, context) {
  const { source, phase, previous, expected } = input;
  const document = { kind: "workspace_file", path: source.comparePath, mode: "extract" };
  const local = { ...context, binding: context.binding?.document };
  if (phase !== "preview" && !local.binding) fail("WATCH_SOURCE_DENIED");
  const readDocument = () =>
    file(
      {
        ...input,
        source: document,
        expected: expected?.document,
        previous: { identity: previous?.identity, stamp: previous?.stamp, since: previous?.since },
      },
      local,
    );
  if (phase === "publish") {
    // Finish every remote request before the final local version check.
    // Checks can turn red even without a new commit.
    await pull({ ...input, phase: "review" }, context);
    await readDocument();
    return true;
  }
  const result = await pull(input, context);
  if (phase === "preview") {
    const { binding, identity } = await readDocument();
    return { ...result, identity, binding: { ...result.binding, document: binding } };
  }
  if (phase === "review") {
    const { text } = await readDocument();
    return { ...result, document: { path: document.path, text } };
  }
  const checkpoint = { ...result.checkpoint, identity: previous?.identity ?? null };
  if (!result.evidence) {
    if (result.reason === "already_observed")
      Object.assign(checkpoint, { stamp: previous?.stamp, since: previous?.since });
    return { ...result, checkpoint };
  }
  const observed = await readDocument();
  const { identity, stamp, since } = observed.checkpoint;
  Object.assign(checkpoint, { identity, stamp, since });
  if (!observed.evidence) {
    delete checkpoint.pendingVersion;
    return { outcome: "no_change", reason: observed.reason, checkpoint };
  }
  return { ...result, checkpoint, evidence: { ...result.evidence, document: observed.evidence } };
}

// No tool function, destination, prompt or runtime is supplied by a user or
// model. Only the two internal adapters can call read(), in a fixed sequence.
async function runInvestigation({
  source,
  phase,
  previous,
  expected,
  now,
  signal,
  assertCurrent,
  reserve,
  workspace,
  protectedRoots,
  managedWorkspaceRoot,
  binding,
  request,
}) {
  const input = freeze(structuredClone({ source, phase, previous, expected, now }));
  if (
    !isInvestigation(input.source) ||
    !["preview", "observe", "review", "publish"].includes(phase) ||
    ((phase === "review" || phase === "publish") && !expected)
  )
    fail("WATCH_INVALID");
  const comparing = input.source.kind === "github_pr" && !!input.source.comparePath;
  const tools = comparing
    ? [...plans.github_pr, ...plans.workspace_file]
    : plans[input.source.kind];
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(LIMITS.timeoutMs)]);
  const guard = () => {
    bounded.throwIfAborted();
    assertCurrent();
  };
  guard();
  if (phase === "observe") reserve("wakes");
  let calls = 0;
  const context = Object.freeze({
    request,
    workspace,
    protectedRoots,
    managedWorkspaceRoot,
    binding: freeze(structuredClone(binding)),
    read: async (name, task) => {
      guard();
      if (!tools.includes(name)) fail("WATCH_SOURCE_DENIED");
      if (++calls > LIMITS.callsPerPhase) fail("WATCH_BUDGET_EXHAUSTED");
      reserve("calls", name);
      let abort;
      const stopped = new Promise((_, reject) => {
        abort = () => reject(bounded.reason);
        bounded.addEventListener("abort", abort, { once: true });
      });
      try {
        guard();
        const value = await Promise.race([stopped, task(bounded)]);
        guard();
        return value;
      } finally {
        bounded.removeEventListener("abort", abort);
      }
    },
  });
  const execute = comparing ? compare : input.source.kind === "github_pr" ? pull : file;
  const result = await execute(input, context);
  guard();
  return result;
}

module.exports = {
  isInvestigation,
  authorizedInvestigation,
  quotedLiteral: literal,
  runInvestigation,
  LIMITS,
};
