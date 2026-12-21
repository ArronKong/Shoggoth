"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: yieldRequest } = require("node:timers/promises");
const { fixture } = require("./fixtures/follow-up-watch.cjs");
const { probe } = require("../app/agent-service/condition-watch-probe");

const minute = 60_000;
const hour = 60 * minute;

async function pair(t, pages) {
  const f = await fixture(t, "B");
  const at = f.time + 2 * hour;
  const calls = [];
  const repositories = { alpha: 101, beta: 202 };
  const request = async (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, "https://api.github.com");
    assert.equal(options.method, "GET");
    const [, repo, list] = u.pathname.match(/^\/repos\/octo\/(alpha|beta)(\/releases)?$/u);
    calls.push({ repo, time: f.time });
    // Give another pending probe a turn between every pair of pages.
    await yieldRequest();
    if (f.throttle && repo === "alpha") return f.throttle;
    const headers = { "content-type": "application/json" };
    let data = { id: repositories[repo], full_name: "octo/" + repo, private: false };
    if (list) {
      const page = Number(u.searchParams.get("page"));
      assert.ok(page >= 1 && page <= pages);
      const link = (n, rel) => {
        const target = new URL(url);
        target.searchParams.set("page", String(n));
        return "<" + target.href + '>; rel="' + rel + '"';
      };
      const links = [];
      if (page > 1) links.push(link(page - 1, "prev"));
      if (page < pages) links.push(link(page + 1, "next"), link(pages, "last"));
      if (links.length) headers.link = links.join(", ");
      data = Array.from({ length: page === pages ? 1 : 100 }, (_, i) => ({
        id: 100 * page + i,
        published_at: new Date(at - 3 * hour).toISOString(),
        draft: false,
        prerelease: false,
      }));
    }
    return { url, status: 200, headers, body: Buffer.from(JSON.stringify(data)) };
  };
  const inject = () => {
    f.service.readProbe = (definition, options) => probe(definition, { ...options, request });
  };
  inject();
  const ids = [];
  for (const [repo, repoId] of Object.entries(repositories)) {
    const watch = await f.create({
      name: "版本检查 " + repo,
      source: { kind: "github_activity", owner: "octo", repo },
      predicate: { op: "no_releases", at: at + ids.length * minute, durationMs: hour },
    });
    assert.equal(f.store.get(watch.id).binding.repoId, repoId);
    ids.push(watch.id);
  }
  calls.length = 0;
  const restart = async () => {
    await f.restart("B");
    inject();
  };
  const notices = () =>
    f.events.filter((e) => e.kind === "assistant").map((e) => e.content.proactiveNotice.watchId);
  return { f, at, ids, calls, restart, notices };
}

test("two 20-page release checks complete when delivery and a second check share a quota reset", async (t) => {
  const { f, at, ids, calls, notices } = await pair(t, 20);
  await f.tick(null, at - f.time);
  assert.equal(f.store.get(ids[0]).state, "finishing");
  await f.tick(null, minute);
  assert.deepEqual(notices(), []);
  // A full pass costs 42 reads. Splitting each new 54-read window evenly
  // between the two probes would prevent either from reaching page 20 twice.
  for (let n = 1; n <= 5 && notices().length < 2; n++) {
    const start = calls.length;
    await f.tick(null, at + n * hour - f.time);
    assert.ok(calls.length - start <= 54);
  }
  assert.deepEqual(notices().sort(), [...ids].sort());
  for (const id of ids) assert.equal(f.store.get(id).state, "completed");
});

test("another repository respects the shared GitHub cooldown across a cold restart", async (t) => {
  for (const status of [429, 403]) {
    const { f, at, ids, calls, restart, notices } = await pair(t, 1);
    f.throttle = {
      status,
      headers:
        status === 429
          ? { "retry-after": "900" }
          : { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(at / 1000 + 899) },
    };
    await f.tick(null, at - f.time);
    assert.deepEqual(calls, [{ repo: "alpha", time: at }]);
    f.throttle = null;
    await restart();
    await f.tick(null, minute);
    await f.tick(null, 14 * minute - 1);
    assert.equal(calls.length, 1, status + " cooldown must also protect beta");
    assert.deepEqual(notices(), []);
    await f.tick(null, 1);
    await f.tick(null, minute);
    assert.deepEqual(notices().sort(), [...ids].sort());
  }
});

test("a restart after 54 reads cannot reopen the rolling hourly budget", async (t) => {
  const { f, at, ids, calls, restart, notices } = await pair(t, 20);
  await f.tick(null, at - f.time);
  assert.equal(calls.length, 54);
  await restart();
  await f.tick(null, minute);
  assert.equal(calls.length, 54);
  assert.deepEqual(notices(), []);
  assert.equal(f.store.get(ids[1]).nextDueAt, at + hour);
  const { calls: times } = f.store.githubQuota();
  assert.deepEqual(times, Array(54).fill(at));
  await f.tick(null, hour - minute);
  assert.deepEqual(notices(), [ids[0]]);
  assert.ok(calls.length <= 108);
});
