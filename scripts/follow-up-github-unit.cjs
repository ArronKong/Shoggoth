"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizePullSource,
  pullUrl,
  readPullHead,
  readPullReview,
} = require("../app/agent-service/follow-up-github");

const source = {
  kind: "github_pr",
  owner: "Example",
  repo: "Demo.Tools",
  number: 12,
  requiredChecks: ["Build / Linux", "lint"],
};
const api = "https://api.github.com/repos/example/demo.tools";
const url = "https://github.com/example/demo.tools/pull/12";
const sha = "a".repeat(40),
  baseSha = "b".repeat(40),
  oldSha = "c".repeat(40);
const head = { sha, baseSha, url, state: "open", changedFiles: 1, additions: 1, deletions: 1 };
const patch = "@@ -1,2 +1,2 @@\n unchanged\n-old\n+new";
const file = { filename: "a.js", status: "modified", patch };
const incomplete = { code: "WATCH_EVIDENCE_INCOMPLETE" };
const denied = { code: "WATCH_SOURCE_DENIED" };

function fixture() {
  const controller = new AbortController();
  const data = {
    head: {
      number: 12,
      state: "open",
      merged: false,
      html_url: url,
      body: "do not pass to reviewer",
      base: { sha: baseSha, repo: { full_name: "Example/Demo.Tools", private: false } },
      head: { sha },
      changed_files: 1,
      additions: 1,
      deletions: 1,
      diff_url: "https://untrusted.invalid/",
    },
    checks: {
      total_count: 1,
      check_runs: [
        {
          id: 1,
          name: "Build / Linux",
          head_sha: sha,
          status: "completed",
          conclusion: "success",
          output: { title: "untrusted" },
        },
      ],
    },
    status: {
      sha,
      total_count: 1,
      state: "success",
      statuses: [
        {
          id: 2,
          context: "lint",
          state: "success",
          description: "do not pass to reviewer",
          target_url: "https://untrusted.invalid/",
        },
      ],
    },
    diff: {
      base_commit: { sha: baseSha },
      total_commits: 2,
      commits: [{ sha: oldSha }, { sha }],
      files: [
        { ...file, additions: 1, deletions: 1, changes: 2, raw_url: "https://untrusted.invalid/" },
      ],
    },
  };
  const calls = [],
    requests = [];
  const context = {
    read: async (name, execute) => {
      calls.push(name);
      return execute(controller.signal);
    },
    request: async (url, options) => {
      requests.push({ url, options });
      const payload = data[calls.at(-1).slice(7)];
      return {
        url,
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
        body: Buffer.from(JSON.stringify(payload)),
      };
    },
  };
  return {
    controller,
    context,
    data,
    calls,
    requests,
    review: () => readPullReview(source, head, context),
  };
}

test("source binds exactly one public repository, PR and explicit required contexts", () => {
  const valid = normalizePullSource(source);
  assert.deepEqual(valid, { ...source, owner: "example", repo: "demo.tools" });
  assert.notEqual(valid.requiredChecks, source.requiredChecks);
  assert.equal(pullUrl(source), url);
  for (const change of [
    { owner: "../internal" },
    { repo: ".." },
    { repo: "%2e" },
    { repo: "a/b" },
    { owner: ["owner"] },
    { repo: "x?secret=y" },
    { number: 0 },
    { number: "12" },
    { number: 1.5 },
    { token: "secret" },
    { url },
    { kind: "public_json" },
    ...[
      [],
      ["  "],
      ["x", "X"],
      ["a\nb"],
      ["a".repeat(129)],
      new Array(2),
      Array.from({ length: 17 }, (_, i) => "test" + i),
    ].map((requiredChecks) => ({ requiredChecks })),
  ]) {
    assert.throws(() => normalizePullSource({ ...source, ...change }), { code: "WATCH_INVALID" });
  }
});

test("only four allowlisted GETs with no credentials, provider links or redirects; review is a bounded projection", async () => {
  const { context, calls, requests, controller } = fixture();
  const snapshot = await readPullHead(source, context);
  assert.deepEqual(snapshot, head);
  assert.deepEqual(await readPullReview(source, snapshot, context), {
    ready: true,
    checks: source.requiredChecks.map((name) => ({ name, passed: true })),
    diff: [file],
  });
  assert.deepEqual(calls, ["github.head", "github.checks", "github.status", "github.diff"]);
  assert.deepEqual(
    requests.map((r) => r.url),
    [
      api + "/pulls/12",
      api + "/commits/" + sha + "/check-runs?filter=latest&per_page=100",
      api + "/commits/" + sha + "/status?per_page=100",
      api + "/compare/" + baseSha + "..." + sha,
    ],
  );
  for (const { options } of requests) {
    assert.equal(options.signal, controller.signal);
    assert.equal(options.method, "GET");
    assert.equal(options.allowRedirects, false);
    assert.equal(options.maxBytes, 1024 * 1024);
    assert.equal(options.body, undefined);
    assert.deepEqual(Object.keys(options.headers).sort(), [
      "Accept",
      "Cache-Control",
      "X-GitHub-Api-Version",
    ]);
  }
});

test("closed and merged stop after the head read; repository changes and malformed identity fail closed", async () => {
  for (const merged of [true, false]) {
    const { context, data, calls } = fixture();
    Object.assign(data.head, { state: "closed", merged });
    const snapshot = await readPullHead(source, context);
    assert.equal(snapshot.state, merged ? "merged" : "closed");
    assert.deepEqual(await readPullReview(source, snapshot, context), {
      ready: false,
      checks: [],
      diff: [],
    });
    assert.deepEqual(calls, ["github.head"]);
  }
  for (const change of [
    { number: 13 },
    { html_url: "https://evil.invalid" },
    { base: { sha, repo: { private: true } } },
    { base: { sha, repo: { private: false, full_name: "example/other" } } },
  ]) {
    const { data, context } = fixture();
    Object.assign(data.head, change);
    await assert.rejects(readPullHead(source, context), denied);
  }
  for (const change of [
    { merged: true },
    { merged: null },
    { head: { sha: "main" } },
    { changed_files: null },
  ]) {
    const { data, context } = fixture();
    Object.assign(data.head, change);
    await assert.rejects(readPullHead(source, context), incomplete);
  }
  const { context, calls } = fixture();
  await assert.rejects(readPullReview(source, { ...head, sha: "../repo" }, context), denied);
  await assert.rejects(readPullReview({ ...source, number: 13 }, head, context), denied);
  assert.deepEqual(calls, []);
});

test("missing checks, pending, skipped, neutral, failed or conflicting results never authorize a diff", async () => {
  for (const change of [
    { conclusion: "neutral" },
    { conclusion: "skipped" },
    { conclusion: "failure" },
    { status: "queued", conclusion: null },
    { name: "build / linux" },
    { status: "in_progress" },
  ]) {
    const { data, review, calls } = fixture();
    Object.assign(data.checks.check_runs[0], change);
    assert.equal((await review()).ready, false);
    assert.deepEqual(calls, ["github.checks", "github.status"]);
  }
  for (const reverse of [true, false]) {
    const { data, review } = fixture();
    data.checks.check_runs.push({ ...data.checks.check_runs[0], id: 3, conclusion: "failure" });
    data.checks.total_count++;
    if (reverse) data.checks.check_runs.reverse();
    assert.deepEqual((await review()).diff, []);
  }
  const { data, review } = fixture();
  data.status.statuses.push({ id: 3, context: "Build / Linux", state: "failure" });
  data.status.total_count++;
  data.status.state = "failure";
  assert.equal((await review()).ready, false);
  data.status.statuses[1].context = "unrelated";
  assert.equal((await review()).ready, true);
  data.status = { sha, total_count: 0, statuses: [], state: "pending" };
  assert.equal((await review()).ready, false);
});

test("old checks and status pages cannot authorize a different commit, even during a head change", async () => {
  for (const change of [
    (d) => {
      d.checks.check_runs[0].head_sha = oldSha;
    },
    (d) => {
      d.status.sha = oldSha;
    },
    (d) => {
      d.status.statuses[0].sha = oldSha;
    },
    (d) => {
      d.status.state = "failure";
    },
    (d) => {
      d.status.total_count++;
    },
    (d) => {
      delete d.checks.total_count;
    },
    (d) => {
      d.checks.check_runs.push(d.checks.check_runs[0]);
      d.checks.total_count++;
    },
  ]) {
    const { data, calls, review } = fixture();
    change(data);
    await assert.rejects(review(), incomplete);
    assert.ok(!calls.includes("github.diff"));
  }
  const { context, requests } = fixture();
  const mutable = structuredClone(source),
    snapshot = { ...head };
  const review = readPullReview(mutable, snapshot, context);
  mutable.repo = "other";
  mutable.requiredChecks.length = 0;
  snapshot.sha = oldSha;
  assert.equal((await review).checks.length, 2);
  assert.equal(requests.at(-1).url, api + "/compare/" + baseSha + "..." + sha);
});

test("comparison requires exact base, commit, file and hunk coverage with no clipping", async () => {
  for (const change of [
    (d) => {
      d.base_commit.sha = oldSha;
    },
    (d) => {
      d.commits.reverse();
    },
    (d) => {
      d.total_commits++;
    },
    (d) => {
      d.files = [];
    },
    (d) => {
      d.files[0].patch = undefined;
    },
    (d) => {
      d.files[0].patch = patch.slice(0, -5);
    },
    (d) => {
      d.files[0].patch = patch.replace("+1,2", "+1,3");
    },
    (d) => {
      d.files[0].patch += "x".repeat(6144);
    },
    (d) => {
      d.files[0].truncated = true;
    },
    (d) => {
      d.files[0].changes++;
    },
    (d) => {
      d.truncated = true;
    },
  ]) {
    const { data, review } = fixture();
    change(data.diff);
    await assert.rejects(review(), incomplete);
  }
  const { data, context } = fixture();
  await assert.rejects(readPullReview(source, { ...head, changedFiles: 2 }, context), incomplete);
  await assert.rejects(readPullReview(source, { ...head, additions: 2 }, context), incomplete);
  data.diff.files[0].patch =
    "@@ -1 +0,0 @@\n-old\n@@ -4,0 +4 @@\n+new\n\\ No newline at end of file";
  assert.equal((await readPullReview(source, head, context)).ready, true);
});

test("redirects, pagination, HTTP limits, invalid UTF-8 and upstream errors are bounded and sanitized", async () => {
  for (const [change, expected] of [
    [{ status: 302 }, denied],
    [{ url: "https://other.invalid" }, denied],
    [{ status: 206 }, incomplete],
    [{ status: 429 }, { code: "WATCH_RATE_LIMITED" }],
    [
      {
        headers: {
          "content-type": "application/json",
          link: '<https://other.invalid/>; rel="next"',
        },
      },
      incomplete,
    ],
    [{ body: Buffer.alloc(1024 * 1024 + 1) }, incomplete],
    [{ body: Buffer.from([255]) }, incomplete],
    [{ headers: { "content-type": "text/html" } }, incomplete],
  ]) {
    const { context, calls } = fixture();
    const request = context.request;
    context.request = async (...args) => ({ ...(await request(...args)), ...change });
    await assert.rejects(readPullHead(source, context), expected);
    assert.equal(calls.length, 1);
  }
  const { context } = fixture();
  context.request = async () => {
    throw Object.assign(new Error("redacted"), { code: "WEB_UNAVAILABLE", cause: { status: 403 } });
  };
  await assert.rejects(
    readPullHead(source, context),
    (e) => e.code === "WATCH_RATE_LIMITED" && !e.message.includes("redacted"),
  );
});

test("budget refusal and cancellation stop further network reads", async () => {
  const { context, requests, controller } = fixture();
  const read = context.read;
  context.read = (tool, execute) => {
    if (tool === "github.status") throw new Error("budget");
    return read(tool, execute);
  };
  await assert.rejects(readPullReview(source, head, context), /budget/);
  assert.equal(requests.length, 1);
  controller.abort();
  await assert.rejects(readPullHead(source, context), { name: "AbortError" });
  assert.equal(requests.length, 1);
});
