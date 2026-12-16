"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const yaml = require("js-yaml");
const { releaseRequest } = require("./release-http.cjs");
const { recoverRelease } = require("./release-recovery.cjs");
const {
  selectMainSourceCi,
  selectPullRequestSourceCi,
  verifySourceCiProof,
  sourceCiJobs,
} = require("./release-source-ci.cjs");
const {
  createIntent,
  assertAccepted,
  assertAudits,
  publishAccepted,
  verifyPublishedReceipt,
  gateNames,
  releaseCiJobNames,
} = require("./release-publication.cjs");
const { packageNames } = require("./release-draft.cjs");

const repo = "ArronKong/Shoggoth",
  sha = "a".repeat(40),
  tag = "v1.2.3",
  version = "1.2.3";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const clone = (value) => structuredClone(value);
const response = (value) =>
  new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });

test("transient GET failures use bounded backoff without exposing response bodies", async () => {
  let calls = 0;
  const delays = [];
  const result = await releaseRequest(
    "https://api.github.com",
    {},
    {
      fetch: async () =>
        ++calls < 3 ? new Response("private response", { status: 502 }) : response({ ok: true }),
      sleep: async (delay) => delays.push(delay),
    },
  );
  assert.deepEqual(await result.json(), { ok: true });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1500, 3000]);
});

for (const method of ["POST", "PATCH"])
  test(`${method} responses and lost responses are never automatically replayed`, async () => {
    for (const transport of [false, true]) {
      let calls = 0;
      await assert.rejects(
        releaseRequest(
          "https://api.github.com",
          { method },
          {
            fetch: async () => {
              calls++;
              if (transport) throw new TypeError("fetch failed");
              return new Response("secret", { status: 502 });
            },
          },
        ),
        /Release (POST|PATCH)/u,
      );
      assert.equal(calls, 1);
    }
  });

test("credentials, validation errors and long rate-limit waits stop immediately", async () => {
  for (const status of [401, 403, 404, 422, 429]) {
    let calls = 0;
    await assert.rejects(
      releaseRequest(
        "https://api.github.com",
        {},
        {
          fetch: async () => {
            calls++;
            return new Response("secret", { status, headers: { "retry-after": "600" } });
          },
        },
      ),
      (error) => error.status === status && !error.message.includes("secret"),
    );
    assert.equal(calls, 1);
  }
});

test("exhausted read retries stop after three requests", async () => {
  let calls = 0;
  await assert.rejects(
    releaseRequest(
      "https://api.github.com",
      {},
      {
        fetch: async () => {
          calls++;
          throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
        },
        sleep: async () => {},
      },
    ),
    /transport failed/u,
  );
  assert.equal(calls, 3);
});

test("primary rate-limit reset is respected and a TLS trust error is final", async () => {
  let calls = 0;
  const fetch = async () => {
    calls++;
    return new Response(null, {
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "120" },
    });
  };
  await assert.rejects(
    releaseRequest(
      "https://api.github.com",
      {},
      {
        fetch,
        now: () => 60_000,
        sleep: async () => assert.fail("Do not poll through the rate limit"),
      },
    ),
    (error) => error.rateLimited && !error.retryable && error.retryAfterMs === 60_000,
  );
  assert.equal(calls, 1);
  await assert.rejects(
    releaseRequest(
      "https://api.github.com",
      {},
      {
        fetch: async () => {
          calls++;
          throw new TypeError("fetch failed", { cause: { code: "CERT_HAS_EXPIRED" } });
        },
        sleep: async () => assert.fail("Do not retry TLS trust failures"),
      },
    ),
    (error) => !error.retryable,
  );
  assert.equal(calls, 2);
});

function recoveryFixture() {
  const run = {
    id: 42,
    repository: { full_name: repo },
    head_repository: { full_name: repo },
    event: "workflow_dispatch",
    path: ".github/workflows/release.yml",
    name: "Validate signed draft v1.2.3",
    workflow_id: 123,
    head_branch: tag,
    head_sha: sha,
    run_attempt: 1,
    status: "completed",
    conclusion: "failure",
  };
  const job = {
    id: 9,
    name: "source-ci / macos-hook-checks",
    conclusion: "cancelled",
    steps: [],
    runner_id: 0,
    labels: ["macos-latest"],
    check_run_url: `https://api.github.com/repos/${repo}/check-runs/9`,
  };
  const annotations = [
    {
      annotation_level: "failure",
      message: "The job was not acquired by Runner of type hosted even after multiple attempts",
    },
  ];
  const jobs = [
    { id: 6, name: "source-ci / isolated-checks", conclusion: "success" },
    job,
    { id: 7, name: "Sign and notarize arm64", conclusion: "skipped" },
  ];
  const writes = [],
    delays = [],
    records = [];
  const log = { text: "", reads: 0 };
  const client = {
    get: async (route) => {
      if (route === "/actions/workflows/release.yml")
        return { id: 123, path: ".github/workflows/release.yml", name: "Signed macOS draft" };
      if (route === "/actions/runs/42") return clone(run);
      if (route.includes("/jobs?"))
        return clone({
          total_count: jobs.length,
          jobs: jobs.map((job) => ({
            run_id: run.id,
            head_sha: run.head_sha,
            run_attempt: run.run_attempt,
            status: "completed",
            ...job,
          })),
        });
      if (route === "/check-runs/9") return { id: 9 };
      if (route === "/check-runs/9/annotations?per_page=100") return clone(annotations);
      if (route === `/compare/${sha}...main`) return { status: "identical" };
      throw new Error(`Unexpected read: ${route}`);
    },
    assertTag: async (candidate, source) => assert.deepEqual([candidate, source], [tag, sha]),
    request: async (route, options) => {
      if (route === "/actions/jobs/9/logs") {
        log.reads++;
        return new Response(log.text);
      }
      writes.push({ route, ...options });
      run.run_attempt++;
      run.status = "queued";
    },
  };
  return {
    run,
    job,
    jobs,
    annotations,
    client,
    writes,
    delays,
    records,
    log,
    runtime: { sleep: async (ms) => delays.push(ms), record: (item) => records.push(item) },
  };
}

test("the observed pre-execution Mac capacity failure reruns just that job and its dependents", async () => {
  const f = recoveryFixture();
  const result = await recoverRelease(f.client, clone(f.run), f.runtime);
  assert.equal(result.decision, "retried");
  assert.equal(result.nextAttempt, 2);
  assert.deepEqual(f.writes, [{ route: "/actions/jobs/9/rerun", method: "POST" }]);
  assert.deepEqual(f.delays, [60_000]);
  assert.equal(result.reusedSuccessfulJobs, true);
  assert.equal(f.jobs[0].conclusion, "success");
});

function prRecoveryFixture() {
  const f = recoveryFixture();
  const branch = `codex/release-${tag}`;
  Object.assign(f.run, {
    event: "pull_request",
    path: ".github/workflows/ci.yml",
    head_branch: branch,
    pull_requests: [],
  });
  f.job.name = "macos-hook-checks";
  f.jobs[0].name = "isolated-checks";
  f.jobs[2].name = "reviewed-pr-ci";
  const pr = {
    number: 49,
    state: "open",
    base: { ref: "main", repo: { full_name: repo } },
    head: { ref: branch, sha, repo: { full_name: repo } },
  };
  const get = f.client.get;
  f.client.get = async (route) => {
    if (route === "/actions/workflows/ci.yml") return { id: 123, path: f.run.path, name: "CI" };
    if (
      route ===
      `/pulls?state=open&base=main&head=${encodeURIComponent(`ArronKong:${branch}`)}&per_page=100`
    )
      return clone([pr]);
    return get(route);
  };
  f.client.assertTag = async () => assert.fail("PR CI recovery must not operate on a release tag");
  return { ...f, pr };
}

test("PR #49 capacity failure retries only the unstarted Mac on the same open release PR", async () => {
  const f = prRecoveryFixture();
  f.annotations.push({
    annotation_level: "notice",
    message:
      "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.",
  });
  const result = await recoverRelease(f.client, clone(f.run), f.runtime);
  assert.equal(result.decision, "retried");
  assert.deepEqual(result.candidates, [{ id: 9, reason: "hosted-mac-allocation" }]);
  assert.deepEqual(f.writes, [{ route: "/actions/jobs/9/rerun", method: "POST" }]);
});

test("PR capacity recovery does not retry real test failures, stale PRs, or unrelated jobs", async () => {
  for (const kind of [
    "linux-failed",
    "already-assigned",
    "mac-started",
    "extra-error",
    "wrong-label",
    "closed-pr",
    "updated-head",
    "wrong-branch",
  ]) {
    const f = prRecoveryFixture();
    if (kind === "linux-failed") f.jobs[0].conclusion = "failure";
    if (kind === "already-assigned") f.job.runner_id = 42;
    if (kind === "mac-started") f.job.steps = [{ name: "Test Hooks", conclusion: "failure" }];
    if (kind === "extra-error")
      f.annotations.push({ annotation_level: "failure", message: "Action failed" });
    if (kind === "wrong-label") f.job.labels = ["macos-15-intel"];
    if (kind === "closed-pr")
      f.runtime.sleep = async () => {
        f.pr.state = "closed";
      };
    if (kind === "updated-head") f.pr.head.sha = "d".repeat(40);
    if (kind === "wrong-branch") f.run.head_branch = "codex/unrelated";
    if (["closed-pr", "updated-head", "wrong-branch"].includes(kind)) {
      await assert.rejects(recoverRelease(f.client, clone(f.run), f.runtime));
    } else {
      assert.equal(
        (await recoverRelease(f.client, clone(f.run), f.runtime)).decision,
        "needs-attention",
        kind,
      );
    }
    assert.deepEqual(f.writes, [], kind);
  }
});

test("only confirmed hosted shutdowns in restartable jobs are retried", async () => {
  const cancel = "2026-11-13T05:50:38.4170750Z ##[error]The operation was canceled.";
  const shutdown =
    "2026-11-13T05:50:38.1752561Z ##[error]The runner has received a shutdown signal. This can happen when the runner service is stopped, or a manually started runner is canceled.";
  for (const kind of [
    "shutdown",
    "ordinary-cancel",
    "assertion-failure",
    "signing",
    "user-cancelled",
    "unexpected-runner",
  ]) {
    const f = recoveryFixture();
    f.jobs[0].name = "validate";
    f.jobs[2].name = "draft";
    Object.assign(f.job, {
      name: kind === "signing" ? "Sign and notarize arm64" : "source-ci / isolated-checks",
      status: "completed",
      conclusion: "failure",
      labels: kind === "signing" ? ["macos-latest"] : ["ubuntu-latest"],
      runner_group_name: kind === "unexpected-runner" ? "Custom" : "GitHub Actions",
      runner_id: 42,
      steps: [
        { name: "Run tests", conclusion: kind === "assertion-failure" ? "failure" : "cancelled" },
      ],
    });
    f.log.text = kind === "ordinary-cancel" ? cancel : `\ufeff${shutdown}\n${cancel}\n`;
    if (kind === "user-cancelled") f.run.conclusion = "cancelled";
    const result = await recoverRelease(f.client, clone(f.run), f.runtime);
    assert.equal(result.decision, kind === "shutdown" ? "retried" : "needs-attention", kind);
    assert.equal(f.writes.length, kind === "shutdown" ? 1 : 0, kind);
    if (kind === "shutdown") {
      assert.deepEqual(result.candidates, [{ id: 9, reason: "hosted-runner-shutdown" }]);
      assert.equal(f.log.reads, 2);
    }
  }
});

test("a temporary public download error can retry the read-only job after publish", async () => {
  for (const kind of [
    "temporary-read",
    "failed-hash",
    "publication-not-confirmed",
    "failed-install",
  ]) {
    const f = recoveryFixture();
    Object.assign(f.job, {
      name: "verify-public",
      status: "completed",
      conclusion: "failure",
      labels: ["ubuntu-latest"],
      runner_group_name: "GitHub Actions",
      runner_id: 42,
      steps: [
        {
          name:
            kind === "failed-install"
              ? "Install dependencies"
              : "Verify anonymous downloads for the published release",
          conclusion: "failure",
        },
      ],
    });
    f.jobs.push({
      id: 15,
      name: "publish",
      status: "completed",
      conclusion: kind === "publication-not-confirmed" ? "skipped" : "success",
    });
    f.annotations.splice(
      0,
      f.annotations.length,
      {
        annotation_level: "failure",
        message:
          kind === "failed-hash"
            ? "Public size mismatch"
            : "Transient public verification read exhausted",
      },
      { annotation_level: "failure", message: "Process completed with exit code 1." },
    );
    const result = await recoverRelease(f.client, clone(f.run), f.runtime);
    assert.equal(f.writes.length, kind === "temporary-read" ? 1 : 0, kind);
    if (kind !== "publication-not-confirmed")
      assert.equal(result.releaseState, "published-verification-pending");
    if (kind === "temporary-read")
      assert.deepEqual(f.writes, [{ route: "/actions/jobs/9/rerun", method: "POST" }]);
  }
});

test("only the Intel harness timeout before asset verification retries the existing draft job", async () => {
  const marker =
    "Intel first-launch harness self-test subprocess timed out before draft verification.";
  for (const scenario of [
    "timeout",
    "assertion",
    "multiple-errors",
    "other-step",
    "launched",
    "missing-draft",
    "published",
    "other-arch",
  ]) {
    const f = recoveryFixture();
    Object.assign(f.job, {
      name: `native-verification / Native ${scenario === "other-arch" ? "arm64" : "x64"} draft verification`,
      labels: [scenario === "other-arch" ? "macos-latest" : "macos-15-intel"],
      runner_group_name: "GitHub Actions",
      runner_id: 42,
      status: "completed",
      conclusion: "failure",
      steps: [
        {
          name: "Verify first-launch harness and preserve tagged product source",
          status: "completed",
          conclusion: "failure",
        },
        { name: "Download exact draft assets", status: "completed", conclusion: "skipped" },
        {
          name: "Normal quarantined first launch on the empty hosted account",
          status: "completed",
          conclusion: "skipped",
        },
      ],
    });
    if (scenario === "other-step")
      f.job.steps.push({ name: "Preserve first-launch evidence", conclusion: "failure" });
    if (scenario === "launched") f.job.steps[2].conclusion = "success";
    if (scenario !== "missing-draft")
      f.jobs.push({ id: 15, name: "draft", status: "completed", conclusion: "success" });
    if (scenario === "published")
      f.jobs.push({ id: 16, name: "publish", status: "completed", conclusion: "success" });
    f.annotations.splice(
      0,
      f.annotations.length,
      {
        annotation_level: "failure",
        message: scenario === "assertion" ? "First-launch harness self-test failed" : marker,
      },
      { annotation_level: "failure", message: "Process completed with exit code 1." },
    );
    if (scenario === "multiple-errors")
      f.annotations.push({ annotation_level: "failure", message: "Unexpected runner error" });
    const result = await recoverRelease(f.client, clone(f.run), f.runtime);
    assert.equal(result.decision, scenario === "timeout" ? "retried" : "needs-attention", scenario);
    assert.deepEqual(
      f.writes,
      scenario === "timeout" ? [{ route: "/actions/jobs/9/rerun", method: "POST" }] : [],
      scenario,
    );
    if (scenario === "timeout")
      assert.deepEqual(result.candidates, [{ id: 9, reason: "intel-harness-self-test-timeout" }]);
  }
});

test("two automatic recoveries exhaust the three-attempt budget", async () => {
  const f = recoveryFixture();
  for (let attempt = 1; attempt <= 3; attempt++) {
    f.run.run_attempt = attempt;
    f.run.status = "completed";
    const result = await recoverRelease(f.client, clone(f.run), f.runtime);
    assert.equal(result.decision, attempt < 3 ? "retried" : "needs-attention");
  }
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.delays, [60_000, 180_000]);
});

for (const kind of [
  "code-failure",
  "started-job",
  "missing-allocation-annotation",
  "manual-cancel",
  "unknown-job",
  "mixed-failure",
])
  test(`${kind} cannot trigger a release retry`, async () => {
    const f = recoveryFixture();
    if (kind === "code-failure") f.job.conclusion = "failure";
    if (kind === "started-job") f.job.steps = [{ name: "Build", conclusion: "failure" }];
    if (kind === "missing-allocation-annotation") f.annotations.length = 0;
    if (kind === "manual-cancel") f.run.conclusion = "cancelled";
    if (kind === "unknown-job") f.job.name = "unreviewed task";
    if (kind === "mixed-failure")
      f.jobs.push({ id: 15, name: "draft", conclusion: "failure", steps: [] });
    const result = await recoverRelease(f.client, clone(f.run), f.runtime);
    assert.equal(result.decision, "needs-attention");
    assert.equal(f.writes.length, 0);
  });

test("fork, wrong event and unexpected workflow cannot obtain recovery writes", async () => {
  for (const patch of [
    { head_repository: { full_name: "fork/Shoggoth" } },
    { event: "pull_request" },
    { path: ".github/workflows/other.yml" },
    { head_branch: "main" },
  ]) {
    const f = recoveryFixture();
    Object.assign(f.run, patch);
    await assert.rejects(recoverRelease(f.client, clone(f.run), f.runtime));
    assert.equal(f.writes.length, 0);
  }
});

test("a duplicate completion event observes the newer attempt without another POST", async () => {
  const f = recoveryFixture(),
    event = clone(f.run);
  await recoverRelease(f.client, event, f.runtime);
  const again = await recoverRelease(f.client, event, f.runtime);
  assert.equal(again.decision, "already-advanced");
  assert.equal(f.writes.length, 1);
});

test("manual recovery during backoff wins without being duplicated", async () => {
  const f = recoveryFixture(),
    event = clone(f.run);
  f.runtime.sleep = async () => {
    f.run.run_attempt++;
    f.run.status = "queued";
  };
  assert.equal((await recoverRelease(f.client, event, f.runtime)).decision, "already-advanced");
  assert.equal(f.writes.length, 0);
});

test("recovery refuses job IDs belonging to another workflow run", async () => {
  const f = recoveryFixture();
  f.job.run_id = 99;
  await assert.rejects(
    recoverRelease(f.client, clone(f.run), f.runtime),
    /Unexpected job identity/u,
  );
  assert.equal(f.writes.length, 0);
});

test("an uncertain rerun response reconciles the same run and never posts twice", async () => {
  const f = recoveryFixture(),
    original = f.client.request;
  f.client.request = async (...args) => {
    await original(...args);
    throw new TypeError("connection reset");
  };
  assert.equal((await recoverRelease(f.client, clone(f.run), f.runtime)).decision, "retried");
  assert.equal(f.writes.length, 1);
});

test("an unconfirmed retry stops after bounded read-only reconciliation", async () => {
  const f = recoveryFixture();
  f.client.request = async (...args) => {
    f.writes.push(args);
    throw new TypeError("connection reset");
  };
  assert.equal(
    (await recoverRelease(f.client, clone(f.run), f.runtime)).decision,
    "needs-attention",
  );
  assert.equal(f.writes.length, 1);
  assert.equal(f.delays.filter((ms) => ms === 3000).length, 10);
});

const notes = "## English\n\nA reviewed update.\n\n## 简体中文\n\n已审核的更新。";
const intentSettings = {
  version,
  tag,
  sha,
  runId: "42",
  mode: "publish",
  notesFile: `release-notes/${tag}.md`,
  notes,
};

function mainCiFixture() {
  const workflow = { id: 2, path: ".github/workflows/ci.yml", state: "active" };
  const run = {
    id: 7,
    workflow_id: 2,
    path: workflow.path,
    repository: { full_name: repo },
    head_repository: { full_name: repo },
    head_branch: "main",
    head_sha: sha,
    event: "push",
    status: "completed",
    conclusion: "success",
    run_attempt: 1,
    created_at: "2026-11-13T06:00:00Z",
  };
  const jobs = sourceCiJobs.map((name) => ({
    name,
    head_sha: sha,
    run_id: run.id,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
  }));
  const list = { total_count: 1, workflow_runs: [run] };
  const ancestry = { status: "ahead" };
  const routes = new Map([
    ["/actions/workflows/ci.yml", workflow],
    [`/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=10`, list],
    [`/compare/${sha}...main`, ancestry],
    ["/actions/runs/7/jobs?filter=latest&per_page=100", { total_count: 2, jobs }],
    ["/actions/runs/7", run],
  ]);
  const get = async (route) => {
    assert.ok(routes.has(route), route);
    return clone(routes.get(route));
  };
  return { workflow, run, jobs, list, ancestry, get, routes };
}

function prCiFixture() {
  const f = mainCiFixture();
  const head = "b".repeat(40),
    tree = "c".repeat(40);
  const pr = {
    number: 38,
    merged_at: "2026-11-15T12:07:20Z",
    merge_commit_sha: sha,
    base: { ref: "main", repo: { full_name: repo } },
    head: { ref: "codex/release-v1.2.3", sha: head, repo: { full_name: repo } },
  };
  const commit = {
    sha,
    tree: { sha: tree },
    author: { email: "user@users.noreply.github.com" },
    committer: { email: "noreply@github.com" },
  };
  Object.assign(f.run, {
    event: "pull_request",
    head_branch: pr.head.ref,
    head_sha: head,
    pull_requests: [],
  });
  for (const job of f.jobs) {
    job.head_sha = head;
    job.steps = [
      { name: `Tested PR #38 tree ${tree}`, status: "completed", conclusion: "success" },
    ];
  }
  f.routes.set(`/commits/${sha}/pulls?per_page=100`, [pr]);
  f.routes.set(`/git/commits/${sha}`, commit);
  f.routes.set(
    `/actions/workflows/ci.yml/runs?branch=codex%2Frelease-v1.2.3&event=pull_request&head_sha=${head}&per_page=10`,
    f.list,
  );
  return { ...f, pr, commit };
}

test("both jobs must attest the merged PR's exact tree before its CI can be reused", async () => {
  const f = prCiFixture(),
    proof = { runId: 7, runAttempt: 1 };
  assert.deepEqual(await selectPullRequestSourceCi(f, repo, sha), proof);
  assert.deepEqual(await verifySourceCiProof(f, repo, sha, proof), proof);
  for (const mutate of [
    (f) => {
      f.pr.merged_at = null;
    },
    (f) => {
      f.pr.base.ref = "other";
    },
    (f) => {
      f.pr.head.repo.full_name = "fork/Shoggoth";
    },
    (f) => {
      f.run.head_repository.full_name = "fork/Shoggoth";
    },
    (f) => {
      f.commit.tree.sha = "d".repeat(40);
    },
    (f) => {
      f.ancestry.status = "diverged";
    },
    (f) => {
      f.jobs[0].steps = [];
    },
    (f) => {
      f.jobs[0].steps[0].name = f.jobs[0].steps[0].name.replace("#38", "#39");
    },
    (f) => {
      f.jobs[1].steps[0].conclusion = "skipped";
    },
    (f) => {
      f.jobs[1].conclusion = "failure";
    },
    (f) => {
      f.jobs[1].run_attempt = 2;
    },
  ]) {
    const f = prCiFixture();
    mutate(f);
    assert.equal(await selectPullRequestSourceCi(f, repo, sha), null);
    assert.equal(await verifySourceCiProof(f, repo, sha, proof), null);
  }
  const rerun = prCiFixture();
  rerun.run.run_attempt++;
  rerun.jobs.forEach((job) => {
    job.run_attempt++;
  });
  assert.equal(await verifySourceCiProof(rerun, repo, sha, proof), null);
});

test("GitHub's latest attempt may carry forward successful Linux CI with the same merge tree", async () => {
  const f = prCiFixture();
  f.run.run_attempt = 2;
  for (const job of f.jobs) job.run_attempt = 2; // GitHub exposes retained jobs under the latest attempt.
  f.jobs.find((job) => job.name === "isolated-checks").started_at = "2026-11-13T06:00:00Z";
  f.jobs.find((job) => job.name === "macos-hook-checks").started_at = "2026-11-13T06:30:00Z";
  const proof = { runId: f.run.id, runAttempt: 2 };
  assert.deepEqual(await selectPullRequestSourceCi(f, repo, sha), proof);
  assert.deepEqual(await verifySourceCiProof(f, repo, sha, proof), proof);
  f.jobs.find((job) => job.name === "isolated-checks").steps[0].name =
    `Tested PR #38 tree ${"d".repeat(40)}`;
  assert.equal(await verifySourceCiProof(f, repo, sha, proof), null);
});

test("only both successful jobs of the exact same-repo main push CI may be reused", async () => {
  const f = mainCiFixture();
  assert.deepEqual(await selectMainSourceCi(f, repo, sha), { runId: 7, runAttempt: 1 });
  f.jobs.push({ ...f.jobs[0], name: "reviewed-pr-ci" });
  f.routes.get("/actions/runs/7/jobs?filter=latest&per_page=100").total_count++;
  assert.deepEqual(await selectMainSourceCi(f, repo, sha), { runId: 7, runAttempt: 1 });
  const mismatches = [
    (f) => {
      f.workflow.state = "disabled_manually";
    },
    (f) => {
      f.list.total_count = 2;
    },
    (f) => {
      f.run.event = "pull_request";
    },
    (f) => {
      f.run.head_branch = "codex/release";
    },
    (f) => {
      f.run.head_sha = "b".repeat(40);
    },
    (f) => {
      f.run.workflow_id = 22;
    },
    (f) => {
      f.run.head_repository.full_name = "fork/Shoggoth";
    },
    (f) => {
      f.ancestry.status = "diverged";
    },
    (f) => {
      f.jobs[0].name = f.jobs[1].name;
    },
    (f) => {
      f.jobs[0].run_attempt = 2;
    },
    (f) => {
      f.jobs[0].head_sha = "b".repeat(40);
    },
    (f) => {
      f.jobs[0].conclusion = "skipped";
    },
  ];
  for (const mutate of mismatches) {
    const candidate = mainCiFixture();
    mutate(candidate);
    assert.equal(await selectMainSourceCi(candidate, repo, sha), null);
  }
});

test("release can wait for pending exact main CI with a deadline and fall back on missing proof", async () => {
  const f = mainCiFixture();
  f.run.status = "in_progress";
  f.run.conclusion = null;
  const start = Date.parse(f.run.created_at);
  let clock = start;
  const proof = await selectMainSourceCi(f, repo, sha, {
    wait: true,
    now: () => clock,
    pause: async (ms) => {
      clock += ms;
      f.run.status = "completed";
      f.run.conclusion = "success";
    },
  });
  assert.deepEqual(proof, { runId: 7, runAttempt: 1 });
  assert.equal(clock - start, 20_000);

  f.run.status = "in_progress";
  f.run.conclusion = null;
  clock = start + 40 * 60_000 - 1000;
  const expired = await selectMainSourceCi(f, repo, sha, {
    wait: true,
    now: () => clock,
    pause: async (ms) => {
      assert.equal(ms, 1000);
      clock += ms;
    },
  });
  assert.equal(expired, null);
  assert.equal(
    await selectMainSourceCi(f, repo, sha),
    null,
    "Publication must never wait for a rerun",
  );
});

test("draft is the default; publishing needs committed bilingual notes in the required order", () => {
  assert.equal(createIntent({ version, tag, sha, runId: "42" }).mode, "draft");
  for (const patch of [
    { notesFile: "" },
    { notes: "## 简体中文\n中文\n## English\nEnglish" },
    { notes: "## English\n\n## 简体中文\n中文" },
    { notes: notes + "\n{{source}}" },
    { mode: "unknown" },
  ])
    assert.throws(() => createIntent({ ...intentSettings, ...patch }));
});

function publicationFixture(ci = mainCiFixture()) {
  const intent = createIntent(intentSettings),
    blobs = new Map();
  const names = [...packageNames(version, "arm64"), ...packageNames(version, "x64")];
  for (const name of names) blobs.set(name, Buffer.from(`signed fixture ${name}`));
  const zips = [names[0], names[3]];
  const files = zips.map((url) => ({
    url,
    size: blobs.get(url).length,
    sha512: createHash("sha512").update(blobs.get(url)).digest("base64"),
  }));
  blobs.set(
    "latest-mac.yml",
    Buffer.from(yaml.dump({ version, files, path: zips[1], sha512: files[1].sha512 })),
  );
  blobs.set(
    "SHA256SUMS.txt",
    Buffer.from([...blobs].map(([name, bytes]) => `${hash(bytes)}  ${name}`).join("\n") + "\n"),
  );
  const assets = [...blobs].map(([name, bytes], i) => ({
    id: 101 + i,
    name,
    size: bytes.length,
    digest: `sha256:${hash(bytes)}`,
  }));
  const receipt = {
    releaseId: 5,
    tag,
    sha,
    draft: true,
    runId: "42",
    runAttempt: "1",
    sourceCi: "passed",
    nativeArchitectures: ["arm64", "x64"],
    remoteAssets: clone(assets),
    assets: assets.map(({ id, name, size, digest }) => ({
      id,
      name,
      size,
      sha256: digest.slice(7),
    })),
  };
  const release = {
    id: 5,
    tag_name: tag,
    target_commitish: sha,
    draft: true,
    prerelease: false,
    name: `Shoggoth ${version} — draft validation`,
    body: `<!-- shoggoth-draft-pipeline:${sha} -->`,
    assets,
    html_url: `https://github.com/${repo}/releases/tag/${tag}`,
  };
  const jobs = [...gateNames, ...releaseCiJobNames].map((name, i) => ({
    id: i + 20,
    name,
    status: "completed",
    conclusion: "success",
  }));
  const patches = [],
    records = [];
  const reads = [];
  const client = {
    assertTag: async (candidate, source) => assert.deepEqual([candidate, source], [tag, sha]),
    get: async (route) => {
      reads.push(route);
      if (route === "/actions/runs/42")
        return {
          id: 42,
          head_sha: sha,
          head_branch: tag,
          event: "workflow_dispatch",
          path: ".github/workflows/release.yml",
          repository: { full_name: repo },
          run_attempt: 1,
        };
      if (route === "/actions/runs/9") return { ...ci.run, id: 9, head_sha: "f".repeat(40) };
      if (ci.routes.has(route)) return ci.get(route);
      if (route.includes("/jobs?")) return clone({ total_count: jobs.length, jobs });
      if (route === "") return { full_name: repo, visibility: "public", default_branch: "main" };
      if (route === `/compare/${sha}...main`) return { status: "identical" };
      if (route === `/commits/${sha}/pulls?per_page=100`)
        return [
          {
            merged_at: "2026-01-01T00:00:00Z",
            merge_commit_sha: sha,
            base: { ref: "main", repo: { full_name: repo } },
          },
        ];
      if (route === `/git/commits/${sha}`)
        return {
          author: { email: "user@users.noreply.github.com" },
          committer: { email: "noreply@github.com" },
        };
      if (route === "/releases/5") return clone(release);
      if (route === "/releases/latest")
        return release.draft ? { id: 4, tag_name: "v1.2.2" } : clone(release);
      throw new Error(`Unexpected publication read: ${route}`);
    },
    request: async (route, options) => {
      assert.equal(route, "/releases/5");
      assert.equal(options.method, "PATCH");
      patches.push(JSON.parse(options.body));
      Object.assign(release, patches.at(-1), { published_at: "2026-01-01T00:00:00Z" });
      return response(clone(release));
    },
  };
  const runtime = { record: (item) => records.push(item) };
  return { intent, receipt, release, jobs, patches, records, client, runtime, blobs, ci, reads };
}

test("all acceptance gates publish exactly once and a resume performs only reads", async () => {
  const f = publicationFixture();
  const result = await publishAccepted(f.client, f.intent, f.receipt, f.runtime);
  assert.equal(result.phase, "published");
  assert.equal(f.patches.length, 1);
  assert.equal(f.patches[0].make_latest, "true");
  assert.equal(f.patches[0].draft, false);
  assert.ok(f.release.body.indexOf("## English") < f.release.body.indexOf("## 简体中文"));
  await publishAccepted(f.client, f.intent, f.receipt, f.runtime);
  assert.equal(f.patches.length, 1);
});

for (const name of [...gateNames, ...releaseCiJobNames])
  test(`publication remains blocked when ${name} fails`, async () => {
    const f = publicationFixture();
    f.jobs.find((job) => job.name === name).conclusion = "failure";
    await assert.rejects(publishAccepted(f.client, f.intent, f.receipt), /Release gate failed/u);
    assert.equal(f.patches.length, 0);
    assert.equal(f.release.draft, true);
  });

test("publication rechecks the recorded main CI attempt when in-run CI was skipped", async () => {
  for (const kind of [
    "valid",
    "old-attempt",
    "wrong-run",
    "test-failed",
    "conflicting-in-run-ci",
  ]) {
    const f = publicationFixture();
    f.receipt.sourceCi = { runId: kind === "wrong-run" ? 9 : 7, runAttempt: 1 };
    if (kind === "old-attempt") {
      f.ci.run.run_attempt++;
      f.ci.jobs.forEach((job) => {
        job.run_attempt++;
      });
    }
    if (kind === "test-failed") f.ci.jobs[0].conclusion = "failure";
    for (const job of f.jobs.filter((item) => releaseCiJobNames.includes(item.name))) {
      job.conclusion = kind === "conflicting-in-run-ci" ? "failure" : "skipped";
    }
    if (kind === "valid") await publishAccepted(f.client, f.intent, f.receipt);
    else
      await assert.rejects(
        publishAccepted(f.client, f.intent, f.receipt),
        /CI proof changed|Unexpected release CI result/u,
      );
    assert.equal(f.patches.length, kind === "valid" ? 1 : 0);
  }
});

test("publication accepts an unchanged PR proof and stops when its tested tree differs", async () => {
  for (const changed of [false, true]) {
    const ci = prCiFixture(),
      f = publicationFixture(ci);
    f.receipt.sourceCi = { runId: ci.run.id, runAttempt: ci.run.run_attempt };
    for (const job of f.jobs.filter((item) => releaseCiJobNames.includes(item.name)))
      job.conclusion = "skipped";
    if (changed) ci.commit.tree.sha = "e".repeat(40);
    if (changed)
      await assert.rejects(publishAccepted(f.client, f.intent, f.receipt), /CI proof changed/u);
    else await publishAccepted(f.client, f.intent, f.receipt);
    assert.equal(f.patches.length, changed ? 0 : 1);
  }
});

test("a lost publication response is reconciled without another PATCH", async () => {
  const f = publicationFixture(),
    original = f.client.request;
  f.client.request = async (...args) => {
    await original(...args);
    throw new TypeError("connection reset");
  };
  assert.equal((await publishAccepted(f.client, f.intent, f.receipt)).phase, "published");
  assert.equal(f.patches.length, 1);
});

test("an unconfirmed publication write stays stopped and is never blindly replayed", async () => {
  const f = publicationFixture();
  f.client.request = async () => {
    f.patches.push({});
    throw new TypeError("network down");
  };
  await assert.rejects(publishAccepted(f.client, f.intent, f.receipt), /no duplicate PATCH/u);
  assert.equal(f.patches.length, 1);
  assert.equal(f.release.draft, true);
});

test("wrong run, incomplete native acceptance, edited notes and changed bytes block publication", async () => {
  for (const mutation of [
    (f) => (f.receipt.runId = "43"),
    (f) => f.receipt.nativeArchitectures.pop(),
    (f) => (f.intent.notes += " edited"),
    (f) => f.release.assets[0].id++,
    (f) => (f.intent.mode = "draft"),
  ]) {
    const f = publicationFixture();
    mutation(f);
    await assert.rejects(publishAccepted(f.client, f.intent, f.receipt));
    assert.equal(f.patches.length, 0);
  }
});

test("older versions and a moved tag cannot replace Latest", async () => {
  for (const kind of ["newer-latest", "moved-tag"]) {
    const f = publicationFixture(),
      get = f.client.get;
    if (kind === "newer-latest")
      f.client.get = async (route) =>
        route === "/releases/latest" ? { id: 6, tag_name: "v1.2.4" } : get(route);
    else
      f.client.assertTag = async () => {
        throw new Error("Version tag moved");
      };
    await assert.rejects(publishAccepted(f.client, f.intent, f.receipt));
    assert.equal(f.patches.length, 0);
  }
});

test("publication audits must pass and remain fresh", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-release-audits-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const name of ["audit-root.json", "audit-ui.json"])
    fs.writeFileSync(
      path.join(directory, name),
      JSON.stringify({
        npmExitCode: 0,
        rawReport: { auditReportVersion: 2 },
        decision: { passed: true },
      }),
    );
  assertAudits(directory);
  const file = path.join(directory, "audit-root.json"),
    old = new Date(Date.now() - 3 * 60 * 60_000);
  fs.utimesSync(file, old, old);
  assert.throws(() => assertAudits(directory), /Fresh/u);
  fs.writeFileSync(
    file,
    JSON.stringify({
      npmExitCode: 1,
      rawReport: { auditReportVersion: 2 },
      decision: { passed: false },
    }),
  );
  assert.throws(() => assertAudits(directory), /failed/u);
});

async function anonymousFixture(f, publication, { corrupt = "", latestMoved = false } = {}) {
  const requests = [];
  const request = async (url, options) => {
    requests.push({ url, ...options });
    assert.ok(!Object.keys(options.headers).some((key) => /authorization|cookie/iu.test(key)));
    assert.equal(new URL(url).origin, "https://github.com");
    if (url.endsWith("/releases/latest") || url.includes("/releases/tag/")) {
      const page = new Response("release page");
      const urlToCheck =
        url.endsWith("/releases/latest") && latestMoved
          ? publication.url.replace(tag, "v1.2.4")
          : publication.url;
      Object.defineProperty(page, "url", { value: urlToCheck });
      return page;
    }
    const name = decodeURIComponent(url.split("/").pop()),
      bytes = f.blobs.get(name);
    assert.ok(bytes, name);
    if (options.method === "HEAD")
      return new Response(null, {
        headers: { "content-length": String(bytes.length + (corrupt === name ? 1 : 0)) },
      });
    return new Response(bytes);
  };
  const result = await verifyPublishedReceipt(f.client, publication, f.intent, { request });
  return { result, requests };
}

test("anonymous post-publication verification checks all downloads, updater and checksum entries", async () => {
  const f = publicationFixture(),
    publication = await publishAccepted(f.client, f.intent, f.receipt);
  f.reads.length = 0;
  const { result, requests } = await anonymousFixture(f, publication);
  assert.deepEqual(f.reads, [`/releases/${publication.releaseId}`]);
  assert.equal(result.authenticated, false);
  assert.equal(result.downloads.length, 8);
  assert.equal(result.checksumEntries, 7);
  assert.equal(requests.filter((item) => item.method === "HEAD").length, 8);
  assert.ok(
    !requests.some((item) => item.method === "GET" && /\.(?:zip|dmg)$/u.test(item.url)),
    "Do not download large packages to verify public links",
  );
});

test("public download mismatch reports failure while preserving the public release and its asset IDs", async () => {
  const f = publicationFixture(),
    publication = await publishAccepted(f.client, f.intent, f.receipt);
  await assert.rejects(
    anonymousFixture(f, publication, { corrupt: packageNames(version, "arm64")[0] }),
    /Public size mismatch/u,
  );
  await assert.rejects(
    anonymousFixture(f, publication, { latestMoved: true }),
    /Latest redirect differs/u,
  );
  assert.equal(f.release.draft, false);
  assert.equal(f.patches.length, 1);
  await publishAccepted(f.client, f.intent, f.receipt);
  assert.equal(f.patches.length, 1);
});

test("public verification checks Release ID and asset identity before making anonymous requests", async () => {
  const f = publicationFixture(),
    publication = await publishAccepted(f.client, f.intent, f.receipt);
  await assert.rejects(anonymousFixture(f, { ...publication, runId: "99" }));
  f.release.assets[0].id++;
  await assert.rejects(anonymousFixture(f, publication), /Published assets changed/u);
  assert.equal(f.patches.length, 1);
});

test("accepted receipt rejects swapped immutable IDs before any network operation", () => {
  const f = publicationFixture();
  f.receipt.remoteAssets[0].id++;
  assert.throws(() => assertAccepted(f.intent, f.receipt), /bytes differ/u);
});

test("workflow files pin external actions to full commit SHAs and harden release/preview checkouts", () => {
  const workflowsDir = path.join(__dirname, "..", ".github", "workflows");
  const workflowFiles = fs
    .readdirSync(workflowsDir)
    .filter((file) => /\.ya?ml$/u.test(file))
    .sort();
  const hardenedCheckoutWorkflows = new Set([
    "dmg-preview.yml",
    "release.yml",
    "release-recovery.yml",
    "verify-signed-draft.yml",
  ]);
  assert.ok(workflowFiles.length > 0, "Expected at least one GitHub Actions workflow file");
  for (const requiredFile of hardenedCheckoutWorkflows) {
    assert.ok(
      workflowFiles.includes(requiredFile),
      `Missing expected workflow file ${requiredFile}`,
    );
  }

  for (const file of workflowFiles) {
    const workflow = yaml.load(fs.readFileSync(path.join(workflowsDir, file), "utf8"));
    const jobs =
      workflow && typeof workflow === "object" && workflow.jobs
        ? Object.entries(workflow.jobs)
        : [];
    assert.ok(jobs.length > 0, `Expected jobs in ${file}`);
    let checkoutCount = 0;

    for (const [jobName, job] of jobs) {
      if (typeof job?.uses === "string" && !job.uses.startsWith("./")) {
        assert.match(
          job.uses,
          /@[0-9a-f]{40}$/u,
          `${file} job ${jobName} must pin external uses to a 40-char SHA: ${job.uses}`,
        );
      }
      for (const step of Array.isArray(job?.steps) ? job.steps : []) {
        if (typeof step?.uses !== "string" || step.uses.startsWith("./")) continue;
        assert.match(
          step.uses,
          /@[0-9a-f]{40}$/u,
          `${file} job ${jobName} step must pin external action to a 40-char SHA: ${step.uses}`,
        );
        if (hardenedCheckoutWorkflows.has(file) && step.uses.startsWith("actions/checkout@")) {
          checkoutCount++;
          assert.equal(
            step.with?.["persist-credentials"],
            false,
            `${file} job ${jobName} checkout step must set persist-credentials: false`,
          );
        }
      }
    }

    if (hardenedCheckoutWorkflows.has(file)) {
      assert.ok(checkoutCount > 0, `Expected at least one actions/checkout step in ${file}`);
    }
  }
});
