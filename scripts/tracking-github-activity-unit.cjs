"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  activityUrl,
  normalizeActivitySource,
  readActivity,
} = require("../app/agent-service/tracking-github-activity");

const source = { kind: "github_activity", owner: "Some-One", repo: "App.v2" };
const at = Date.UTC(2026, 11, 12);
const durationMs = 86400000;
const start = at - durationMs;
const commits = { source, predicate: { op: "no_commits", at, durationMs } };
const releases = { source, predicate: { ...commits.predicate, op: "no_releases" } };
const sha = (n) => n.toString(16).padStart(40, "0");
const repository = { id: 7, full_name: "Some-One/App.v2", private: false, default_branch: "main" };
const head = { name: "main", commit: { sha: sha(1) } };
const release = (id, time) => ({
  id,
  draft: false,
  prerelease: true,
  published_at: new Date(time).toISOString(),
});
const commit = (id, time) => ({
  sha: sha(id),
  commit: { committer: { date: new Date(time).toISOString() } },
});
const incomplete = { code: "WATCH_EVIDENCE_INCOMPLETE" };
const denied = { code: "WATCH_SOURCE_DENIED" };
const invalid = { code: "WATCH_INVALID" };

function fake(...queue) {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    const entry = queue.shift();
    if (typeof entry === "function") return entry(url, options);
    const [data, link] = entry?.page ? [entry.page, entry.link] : [entry];
    return {
      url,
      status: 200,
      body: Buffer.from(JSON.stringify(data)),
      headers: {
        "content-type": "application/json; charset=utf-8",
        ...(link !== undefined && { link }),
      },
    };
  };
  return { now: at, calls, request };
}

test("normalize only public repository coordinates and Git branch components", async () => {
  const branch = "Feature/Type_3.x";
  assert.deepEqual(normalizeActivitySource({ ...source, branch }), {
    ...source,
    owner: "some-one",
    repo: "app.v2",
    branch,
  });
  assert.equal(activityUrl(source), "https://github.com/some-one/app.v2");
  for (const bad of [
    { owner: "-x" },
    { owner: "a/b" },
    { repo: ".." },
    { repo: "a?b" },
    { token: "x" },
    ...[
      "",
      undefined,
      "-bad",
      ".git",
      "HEAD",
      "x.lock/y",
      "a//b",
      "x/..",
      "y.",
      "x%2fy",
      "x&z",
      "x#y",
      "a@{b",
      "x\n",
    ].map((branch) => ({ branch })),
  ]) {
    assert.throws(() => normalizeActivitySource({ ...source, ...bad }), invalid);
  }
  await assert.rejects(
    readActivity({ ...releases, source: { ...source, branch } }, fake()),
    invalid,
  );
});

test("preview verifies identity and access without making a negative claim", async () => {
  const name = "Feature/x";
  const context = fake(repository, { ...head, name });
  const result = await readActivity(
    { ...commits, source: { ...source, branch: name } },
    { ...context, now: at - 1 },
  );
  assert.deepEqual(result, {
    repoId: 7,
    count: null,
    observedAt: at - 1,
    lastAt: null,
    ref: sha(1),
  });
  assert.equal(context.calls.length, 2);
  assert.equal(
    context.calls[1].url,
    "https://api.github.com/repos/some-one/app.v2/branches/Feature%2Fx",
  );
  const preview = await readActivity(releases, {
    ...fake(repository, [release(1, start)]),
    now: at - 1,
  });
  assert.deepEqual(preview, { ...result, ref: null });
  await assert.rejects(
    readActivity(releases, { ...fake(repository, [release(1, at)]), expectedRepoId: 8 }),
    denied,
  );
});

test("pinned commit snapshot uses committer time, padded endpoints and local closed interval", async () => {
  const rows = [commit(1, at + 1000), commit(2, at), commit(3, start), commit(4, start - 1000)];
  rows[0].commit.author = { date: new Date(at).toISOString() };
  const context = fake(repository, head, rows, rows, repository, head);
  assert.deepEqual(await readActivity(commits, context), {
    repoId: 7,
    count: 2,
    observedAt: at,
    lastAt: at,
    ref: sha(1),
  });
  assert.equal(context.calls.length, 6);
  for (const { url, options } of context.calls) {
    assert.equal(options.method, "GET");
    assert.equal(options.allowRedirects, false);
    assert.equal(options.headers["Cache-Control"], "no-cache");
    assert.ok(!Object.keys(options.headers).some((k) => /authorization|cookie/iu.test(k)));
    assert.ok(url.startsWith("https://api.github.com/repos/some-one/app.v2"));
  }
  for (const { url } of context.calls.slice(2, 4)) {
    assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
      sha: sha(1),
      since: "2026-12-10T23:59:59Z",
      until: "2026-12-12T00:00:01Z",
      page: "1",
      per_page: "100",
    });
  }
  const empty = await readActivity(commits, fake(repository, head, [], [], repository, head));
  assert.equal(empty.count, 0);
  assert.equal(empty.lastAt, null);
});

const link = (page, rel) =>
  "<https://api.github.com/repositories/7/releases?page=" +
  page +
  '&per_page=100>; rel="' +
  rel +
  '"';
const older = Array.from({ length: 100 }, (_, i) => release(i + 1, start - 1000));
const first = { page: older, link: link(2, "next") + ", " + link(2, "last") };
const last = { page: [release(101, start)], link: link(1, "prev") + ", " + link(1, "first") };

test("scan all release pages twice, including prereleases published after older records", async () => {
  const context = fake(repository, first, last, first, last, repository);
  assert.deepEqual(await readActivity(releases, context), {
    repoId: 7,
    observedAt: at,
    ref: null,
    count: 1,
    lastAt: start,
  });
  assert.deepEqual(
    context.calls.slice(1, 5).map(({ url }) => new URL(url).searchParams.get("page")),
    ["1", "2", "1", "2"],
  );
  assert.ok(context.calls.every(({ url }) => !url.includes("/repositories/")));
  const full = await readActivity(releases, fake(repository, older, [], older, [], repository));
  assert.equal(full.count, 0);
  assert.equal(full.lastAt, null);
});

test("reject page gaps, cross-repo links, changed filters, duplicates, hidden overflow and excessive pages", async () => {
  for (const bad of [
    link(3, "next"),
    link(2, "next").replace("/7/", "/8/"),
    link(2, "next").replace("100", "10"),
    link(2, "next").replace("api.github.com", "example.org"),
    link(2, "next") + ", " + link(21, "last"),
    "",
  ]) {
    const context = fake(repository, { ...first, link: bad });
    await assert.rejects(readActivity(releases, context), incomplete);
    assert.equal(context.calls.length, 2);
  }
  for (const pair of [
    [first, { ...last, page: [older[0]] }],
    [first, last.page],
    [first, { ...last, page: [] }],
    [older, last.page],
    [{ ...first, page: [older[0]] }],
    [[...older, ...last.page]],
  ]) {
    await assert.rejects(readActivity(releases, fake(repository, ...pair)), incomplete);
  }
});

test("identity, SHA and listing changes or malformed dates cannot yield negative evidence", async () => {
  for (const bad of [
    { private: true },
    { visibility: "internal" },
    { full_name: "Some-One/other" },
  ]) {
    await assert.rejects(readActivity(commits, fake({ ...repository, ...bad })), denied);
  }
  await assert.rejects(
    readActivity(releases, fake(repository, [], [], { ...repository, id: 8 })),
    denied,
  );
  await assert.rejects(
    readActivity(
      commits,
      fake(repository, head, [], [], repository, { ...head, commit: { sha: sha(2) } }),
    ),
    incomplete,
  );
  await assert.rejects(
    readActivity(commits, fake(repository, head, [], [commit(1, at)])),
    incomplete,
  );
  await assert.rejects(
    readActivity(commits, fake(repository, head, [{ sha: sha(1), commit: {} }])),
    incomplete,
  );
  await assert.rejects(
    readActivity(releases, fake(repository, older.slice(0, 1), [release(1, start)])),
    incomplete,
  );
  for (const bad of [
    { draft: true },
    { id: 0 },
    { published_at: null },
    { published_at: "2026-02-30T00:00:00Z" },
    { truncated: true },
  ]) {
    await assert.rejects(
      readActivity(releases, fake(repository, [{ ...release(1, start), ...bad }])),
      incomplete,
    );
  }
});

test("reject redirects, partial bodies and classified network failures; honor cancellation", async () => {
  for (const [status, code] of [
    [301, denied.code],
    [404, denied.code],
    [206, incomplete.code],
    [429, "WATCH_RATE_LIMITED"],
    [403, "WATCH_RATE_LIMITED"],
    [503, "WATCH_SOURCE_UNAVAILABLE"],
  ]) {
    await assert.rejects(
      readActivity(
        releases,
        fake(() => ({ status })),
      ),
      { code },
    );
  }
  for (const [raw, code] of [
    ["WEB_TIMEOUT", "WATCH_TIMEOUT"],
    ["WEB_TOO_LARGE", incomplete.code],
    ["WEB_REDIRECT_BLOCKED", denied.code],
  ]) {
    await assert.rejects(
      readActivity(
        releases,
        fake(() => {
          throw Object.assign(new Error(), { code: raw });
        }),
      ),
      { code },
    );
  }
  await assert.rejects(
    readActivity(
      releases,
      fake(() => ({ status: 200, url: "https://example.org" })),
    ),
    denied,
  );
  for (const body of [Buffer.from("["), Buffer.from([0xff]), Buffer.alloc(2097153)]) {
    await assert.rejects(
      readActivity(
        releases,
        fake(repository, (url) => ({
          url,
          status: 200,
          body,
          headers: { "content-type": "application/json" },
        })),
      ),
      incomplete,
    );
  }
  const context = fake();
  await assert.rejects(readActivity(releases, { ...context, signal: AbortSignal.abort() }), {
    code: "WATCH_CANCELED",
  });
  assert.equal(context.calls.length, 0);
});

test("primary and secondary quota hints use the later bound and ignore unrelated reset dates", async () => {
  const reset = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(at / 1000 + 900) };
  for (const [headers, delay] of [
    [reset, 901000],
    [{ ...reset, "retry-after": "1200" }, 1200000],
    [{ ...reset, "x-ratelimit-remaining": "5" }, 60000],
    [{ "retry-after": "bad" }, 60000],
  ]) {
    await assert.rejects(
      readActivity(
        releases,
        fake(() => ({ status: 403, headers })),
      ),
      { code: "WATCH_RATE_LIMITED", retryAfter: at + delay },
    );
  }
  await assert.rejects(
    readActivity(
      releases,
      fake(() => ({ status: 429, headers: { "retry-after": "90000" } })),
    ),
    incomplete,
  );
});

test("charge each outgoing request once and propagate rate-limit errors unchanged", async () => {
  const context = fake(repository, first, last, first, last, repository);
  const limit = Object.assign(new Error("reader budget"), { code: "WATCH_RATE_LIMITED" });
  let charges = 0;
  await assert.rejects(
    readActivity(releases, {
      ...context,
      beforeRequest() {
        assert.equal(charges, context.calls.length);
        if (++charges === 4) throw limit;
      },
    }),
    (error) => error === limit,
  );
  assert.equal(charges, 4);
  assert.equal(context.calls.length, 3);
});
