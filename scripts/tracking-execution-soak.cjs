"use strict";

// Opt-in, foreground-only macOS acceptance. No caffeinate, pmset changes,
// user profile, live model, remote connection, or real desktop notification.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");

const REQUIRED_MS = 72 * 60 * 60 * 1000;
const PERIOD = 60000;

function powerTimes() {
  function read(key) {
    const raw = execFileSync("/usr/sbin/sysctl", ["-n", key], { encoding: "utf8", timeout: 5000 });
    const match = raw.match(/^\{\s*sec = (\d+), usec = (\d+)\s*\}/u);
    assert(match, "No kernel power timestamp for " + key);
    return Number(match[1]) * 1000 + Math.floor(Number(match[2]) / 1000);
  }
  return { sleepAt: read("kern.sleeptime"), wakeAt: read("kern.waketime") };
}

function realCycle(times, start, now, previousWake) {
  return (
    times.sleepAt > start &&
    times.wakeAt > times.sleepAt &&
    times.wakeAt > previousWake &&
    times.wakeAt <= now
  );
}

function verdict({ selfTest, elapsedMs, monotonicMs, recoveredCycles }) {
  if (selfTest) return "SELF_TEST_ONLY";
  if (elapsedMs < REQUIRED_MS || monotonicMs < REQUIRED_MS || !recoveredCycles) return "INCOMPLETE";
  return "PASS";
}

async function run(selfTest, withActivity, withPages) {
  assert.equal(process.platform, "darwin");
  process.umask(0o077);
  const root = fs.mkdtempSync("/private/tmp/sg-u47-");
  const report = path.join(root, "soak.jsonl");
  const home = path.join(root, "home");
  fs.mkdirSync(home, { mode: 0o700 });
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    HOME: home,
    TMPDIR: home,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    NO_PROXY: "localhost,127.0.0.1",
  });
  process.chdir(home);
  const write = (data) =>
    fs.appendFileSync(report, JSON.stringify({ at: Date.now(), ...data }) + "\n", { mode: 0o600 });
  console.log(JSON.stringify({ mode: selfTest ? "self-test" : "72h", report }));
  const { createAgentService, PROTOCOL_VERSION } = require("../app/agent-service/server");
  const { requestService, readClientToken } = require("../app/agent-service/client");
  const { DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
  const { resolveServicePaths } = require("../app/agent-service/paths");
  const { probe } = require("../app/agent-service/condition-watch-probe");
  const paths = resolveServicePaths({
    homeDir: home,
    trustedRoot: home,
    stateRoot: home + "/state",
    profileRoot: home + "/profiles",
    cacheRoot: home + "/cache",
  });
  const source = "https://wake.example.test/state",
    aiSource = "https://review.example.test/state";
  const repo = "https://api.github.com/repos/fixture/isolated";
  const extra = "https://second.example.test/news";
  let extraReads = 0,
    oldActivityAt;
  let activityAt,
    activityReads = 0,
    quotaAt = null,
    verifiedAt = null;
  const notifications = new Set();
  let reads = 0,
    models = 0,
    sample = 0,
    interrupted = false,
    duplicate = false;
  const service = createAgentService({
    paths,
    followUpStage: "B",
    prewarmMcpAuth: false,
    autoSparkNotes: false,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString(),
    },
    setCronTimer: () => 1,
    clearCronTimer() {},
    conditionWatchReadProbe: (definition, options) =>
      probe(definition, {
        ...options,
        request: async (url) => {
          if (withActivity && definition.source.kind === "github_activity") {
            const releases = url === repo + "/releases?per_page=100&page=1";
            assert(releases || url === repo);
            activityReads++;
            if (releases && options.now >= activityAt) {
              if (quotaAt === null) {
                quotaAt = Date.now();
                write({ phase: "quota", quotaAt, activityAt });
                return { status: 429, headers: { "retry-after": "60" } };
              }
              assert(
                Date.now() >= quotaAt + PERIOD,
                "GitHub verification ran before the retry time",
              );
              verifiedAt ??= Date.now();
            }
            const listing =
              verifiedAt === null
                ? []
                : [
                    {
                      id: 1,
                      draft: false,
                      prerelease: false,
                      published_at: new Date(activityAt - 1000).toISOString(),
                    },
                  ];
            return {
              url,
              status: 200,
              headers: { "content-type": "application/json" },
              body: Buffer.from(
                JSON.stringify(
                  releases ? listing : { id: 42, full_name: "fixture/isolated", private: false },
                ),
              ),
            };
          }
          if (withPages && definition.source.kind === "public_html") {
            assert(url === source || url === extra);
            if (url === extra) extraReads++;
            reads++;
            return {
              url,
              status: 200,
              headers: { "content-type": "text/html" },
              body: Buffer.from('<div id="version">' + (url === extra ? sample : 0) + "</div>"),
            };
          }
          assert(url === source || url === aiSource);
          reads++;
          return {
            url,
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(JSON.stringify({ value: url === source ? sample : 0 })),
          };
        },
      }),
    notificationSender: async ({ noticeId }) => {
      if (notifications.has(noticeId)) duplicate = true;
      notifications.add(noticeId);
      return { state: "submitted" };
    },
  });
  const stop = new AbortController();
  const interrupt = () => {
    interrupted = true;
    stop.abort();
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  let result;
  try {
    await service.start();
    const watch = service.conditionWatchService,
      store = service.conditionWatchStore;
    const errors = [];
    watch.onError = (error) => errors.push(error?.code ?? "unknown");
    watch.resolveReview = () => ({
      fingerprint: "u47",
      model: "simulated",
      bindingId: "isolated",
      runtime: "codex",
    });
    watch.generateReview = async (input) => {
      models++;
      if (input.operationId.startsWith("watch-notice-"))
        return require("./fixtures/watch-notification.cjs").noticeModel(input);
      const { prompt, recordModel } = input;
      const { id } = JSON.parse(prompt.split("\n").at(-1).slice("Evidence (JSON): ".length));
      recordModel("simulated");
      return {
        model: "simulated",
        text: JSON.stringify({
          decision: "report",
          evidenceIds: [id],
          note: "Isolated test alert",
        }),
      };
    };
    const token = readClientToken(paths);
    const ipc = (method, params) =>
      requestService(paths, { id: randomUUID(), token, version: PROTOCOL_VERSION, method, params });
    const profileId = DEFAULT_AGENT_PROFILE_ID;
    const { session } = await ipc("chat.session.create", {
      operationId: randomUUID(),
      profileId,
      workspace: null,
      createdAt: Date.now(),
    });
    const enable = async function enable(definition) {
      const { watch: row } = await ipc("watch.create", {
        operationId: randomUUID(),
        definition,
        target: { sessionKey: session.sessionKey },
      });
      const { watch: tested } = await ipc("watch.test", {
        watchId: row.id,
        expectedRevision: row.revision,
      });
      assert(tested.preview.ok);
      await ipc("watch.setEnabled", {
        watchId: row.id,
        expectedRevision: tested.revision,
        enabled: true,
        operationId: randomUUID(),
      });
      return row.id;
    };
    const create = (url, ai) =>
      enable({
        name: ai ? "U47 review" : "U47 wake",
        source: { kind: "public_json", url, path: ["value"] },
        predicate: ai ? { op: "equals", value: 0 } : { op: "changed" },
        intervalMs: PERIOD,
        notifyIfInitiallyMatched: ai,
        stopAfterDelivery: ai,
        action: ai ? "agent_review" : "rule_notify",
      });
    // Use isolated transcript events for multi-turn amendments. Production
    // task identity, source quotation, confirmation and storage are unchanged.
    const turn = (name, sourceQuote, args) => {
      const run = {
        id: randomUUID(),
        source: "chat",
        sourceId: session.sessionKey,
        profileId,
        status: "running",
        workspace: session.workspace,
      };
      service.transcriptStore.appendEvent({
        profileId,
        sessionId: session.id,
        id: randomUUID(),
        runId: run.id,
        kind: "user",
        occurredAt: Date.now(),
        content: { text: sourceQuote },
      });
      return watch.tool(
        name,
        { sourceQuote, ...args },
        { run, assertCurrent() {}, operationId: randomUUID(), signal: stop.signal },
      );
    };
    const amend = async function amend(watchId, quote, patch) {
      const expectedRevision = store.get(watchId).revision;
      const plan = await turn("watch_prepare", quote, { watchId, expectedRevision, amend: patch });
      assert(
        plan.needsConfirmation &&
          plan.watchId === watchId &&
          plan.expectedRevision === expectedRevision,
      );
      const result = await turn("watch_update", "确认", {
        watchId,
        expectedRevision,
        setupId: plan.setupId,
        definition: plan.definition,
      });
      assert.equal(result.watch.id, watchId);
      assert.equal(result.watch.revision, expectedRevision + 1);
    };
    const id = withPages
      ? (
          await turn("watch_create", "帮我盯 " + source + " 的 #version，变化时提醒我", {
            definition: {
              name: "U47 pages",
              source: { kind: "public_html", url: source, elementId: "version" },
              predicate: { op: "changed" },
              action: "rule_notify",
              intervalMs: PERIOD,
            },
          })
        ).watch.id
      : await create(source, false);
    const ai = await create(aiSource, true);
    const until = async function until(ready, timeout) {
      const limit = performance.now() + timeout;
      while (!ready()) {
        assert(
          !interrupted && !errors.length && performance.now() < limit,
          "Scheduler did not settle",
        );
        await wait(100, undefined, { signal: stop.signal });
      }
    };
    const messages = () =>
      service.transcriptStore
        .eventsView(profileId, session.id)
        .filter((e) => e.kind === "assistant");
    const published = () =>
      store.db.prepare("SELECT count(*) AS n FROM events WHERE state='published'").get().n;
    await until(
      () =>
        store.get(id).checkpoint?.baseline?.value === (withPages ? "0" : 0) &&
        store.get(ai).state === "completed" &&
        notifications.size === 1,
      15000,
    );
    if (withPages) {
      await amend(id, "再帮我盯一个网站 " + extra + " 的 #version，有变化就提醒我", {
        additionalPage: { kind: "public_html", url: extra, elementId: "version" },
      });
      await until(() => store.get(id).checkpoint?.additional?.baseline?.value === "0", 15000);
    }
    const profile = service.productStore.getAgentProfile(profileId);
    let activityId,
      pageChecks = 0;
    const checkPages = async function checkPages(view, expected) {
      const ids = new Set();
      let cursor;
      do {
        const page = await ipc("followUp.list", {
          agentId: profile.agentId || profile.id,
          view,
          limit: 1,
          ...(cursor && { cursor }),
        });
        assert.equal(page.items.length, 1);
        const key = page.items[0].id;
        assert(!ids.has(key) && expected.includes(key));
        ids.add(key);
        cursor = page.nextCursor;
      } while (cursor);
      assert.deepEqual(ids, new Set(expected));
      pageChecks++;
    };
    if (withActivity) {
      activityAt = Date.now() + (selfTest ? 5000 : 48 * 3600_000);
      const predicate = { op: "no_releases", at: activityAt, durationMs: 48 * 3600_000 };
      if (withPages) oldActivityAt = Date.now() + (selfTest ? 60000 : 24 * 3600_000);
      activityId = await enable({
        name: "U47 public release",
        source: { kind: "github_activity", owner: "fixture", repo: "isolated" },
        predicate: { ...predicate, at: oldActivityAt ?? activityAt },
      });
      if (withPages) {
        await amend(activityId, selfTest ? "把截止时间提前到今天，5 秒后" : "把截止时间改到后天", {
          predicate,
        });
        assert.equal(store.get(activityId).nextDueAt, activityAt);
      }
      await checkPages("all", [id, activityId]);
      if (selfTest) await until(() => store.get(activityId).state === "completed", 100000);
    }
    const start = Date.now(),
      monotonic = performance.now(),
      initial = powerTimes();
    let lastWake = initial.wakeAt,
      recoveredCycles = 0,
      prior = start;
    write({
      phase: "ready",
      selfTest,
      start,
      requiredMs: REQUIRED_MS,
      initial,
      reads,
      models,
      activityAt,
      oldActivityAt,
      withPages,
    });
    while (!interrupted) {
      await wait(selfTest ? 200 : PERIOD, undefined, { signal: stop.signal });
      const times = powerTimes(),
        now = Date.now();
      assert(now >= prior, "Wall clock moved backwards");
      const cycle = realCycle(times, start, now, lastWake);
      if (!cycle) assert(now - prior < 4 * PERIOD, "Unexplained scheduling gap");
      prior = now;
      if (selfTest || cycle) {
        sample++;
        if (selfTest)
          await ipc("watch.checkNow", {
            watchId: id,
            expectedRevision: store.get(id).revision,
            operationId: randomUUID(),
          });
        // In the real run only the normal Service timer can discover a change.
        const observed = () =>
          withPages
            ? store.get(id).checkpoint?.additional?.baseline?.value === String(sample)
            : store.get(id).checkpoint?.baseline?.value === sample;
        await until(
          () => observed() && published() === sample + 1 && notifications.size === sample + 1,
          selfTest && withPages ? 10000 : 2 * PERIOD + 10000,
        );
        assert(store.get(id).checkpoint.observedAt >= now);
        if (withPages) {
          assert(store.get(id).checkpoint.additional.observedAt >= now);
          assert.deepEqual(
            messages()
              .at(-1)
              .content.proactiveNotice.sources.map((row) => row.href),
            [extra],
          );
        }
        if (!selfTest) {
          recoveredCycles++;
          lastWake = times.wakeAt;
        }
        write({
          phase: selfTest ? "synthetic-change" : "recovered",
          ...times,
          observedAt: store.get(id).checkpoint.observedAt,
        });
        prior = Date.now();
      }
      const current = store.get(id),
        chat = messages();
      assert.equal(current.state, "enabled");
      assert(!current.failure && Date.now() - current.checkpoint.observedAt < 3 * PERIOD);
      if (withPages) {
        assert.equal(current.checkpoint.baseline.value, "0");
        assert.equal(current.checkpoint.additional.baseline.value, String(sample));
        assert(Date.now() - current.checkpoint.additional.observedAt < 3 * PERIOD);
        if (Date.now() < activityAt)
          assert.equal(activityReads, 2, "Superseded deadline issued a network request");
      }
      assert.equal(models, 1 + sample);
      assert.ok(chat.every((e) => !e.content.text.includes("由程序自动发送")));
      assert.equal(duplicate, false);
      assert.equal(chat.length, sample + 1);
      assert.equal(new Set(chat.map((e) => e.id)).size, chat.length);
      assert.equal(published(), chat.length);
      assert.equal(notifications.size, chat.length);
      if (withActivity) {
        const activity = store.get(activityId);
        if (activity.state === "completed") {
          assert.equal(activity.reason, "activity_found");
          assert(verifiedAt != null && quotaAt >= activityAt);
          await checkPages("history", [ai, activityId]);
        } else {
          assert.equal(activity.state, "enabled");
          // A wake may straddle the deadline; only assert stable membership.
          if (Date.now() + PERIOD < activityAt) await checkPages("all", [id, activityId]);
          if (quotaAt !== null) assert(Date.now() < quotaAt + 4 * PERIOD || cycle);
        }
      }
      assert.deepEqual(errors, []);
      const stats = {
        selfTest,
        elapsedMs: Date.now() - start,
        monotonicMs: Math.floor(performance.now() - monotonic),
        ...(withActivity && { activityReads, quotaAt, verifiedAt, pageChecks }),
        ...(withPages && {
          extraReads,
          lastAdditionalCheck: current.checkpoint.additional.observedAt,
        }),
        recoveredCycles,
        reads,
        models,
        published: chat.length,
        lastCheck: current.checkpoint.observedAt,
        rss: process.memoryUsage().rss,
        cpu: process.cpuUsage(),
      };
      write({ phase: "sample", ...stats });
      if (selfTest || Math.min(stats.elapsedMs, stats.monotonicMs) >= REQUIRED_MS) {
        if (withActivity) assert.equal(store.get(activityId).state, "completed");
        assert.equal(store.db.prepare("PRAGMA quick_check").get().quick_check, "ok");
        result = { ...stats, status: verdict(stats) };
        break;
      }
    }
  } catch (error) {
    write({
      phase: "stop",
      status: interrupted ? "INTERRUPTED" : "FAILED",
      code: error.code ?? error.name,
    });
    throw error;
  } finally {
    await service.stop();
  }
  assert(!interrupted && result);
  write({ phase: "finished", ...result });
  console.log(JSON.stringify(result));
  if (result.status === "INCOMPLETE") process.exitCode = 2;
}

module.exports = { verdict, realCycle, REQUIRED_MS };
if (require.main === module) {
  const args = process.argv.slice(2);
  const withPages = args[1] === "--with-pages";
  const withActivity = withPages || args[1] === "--with-activity";
  if (args.length !== (withActivity ? 2 : 1) || !["--run", "--self-test"].includes(args[0])) {
    console.log(
      "Usage: node scripts/tracking-execution-soak.cjs --self-test | --run [--with-activity | --with-pages]",
    );
    if (args.length) process.exitCode = 2;
  } else
    run(args[0] === "--self-test", withActivity, withPages).catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
