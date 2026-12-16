"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { normalizeDiagnosticLog, diagnosticLogQuoted, inspectDiagnosticLog, readDiagnosticLog } =
  require("../app/agent-service/tracking-diagnostic-log");

const file = "logs/app.log";
const denied = { code: "WATCH_SOURCE_DENIED" };
const changed = { code: "WATCH_VERSION_CHANGED" };
const incomplete = { code: "WATCH_EVIDENCE_INCOMPLETE" };
async function fixture(t, content = "异常原因未知\n") {
  const workspace = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "watch-log-"));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const target = path.join(workspace, file);
  await fs.mkdir(path.dirname(target));
  await fs.writeFile(target, content);
  const options = {
    workspace,
    path: file,
    signal: new AbortController().signal,
    sanitize: (value) => value,
    expected: null,
  };
  return { target, options, read: (extra) => readDiagnosticLog({ ...options, ...extra }) };
}

test("requires an explicit relative file and an intact diagnostic request", () => {
  assert.deepEqual(normalizeDiagnosticLog({ path: file }), { path: file });
  for (const name of [
    "",
    "/app.log",
    "../app.log",
    "./app.log",
    "a//b.log",
    "x/.env.log",
    "credentials.log",
    "x\\app.log",
    "db.sqlite",
    "x/*.log",
    "a\u202e.log",
  ])
    assert.throws(() => normalizeDiagnosticLog({ path: name }));
  assert.throws(() => normalizeDiagnosticLog({ path: file, extra: true }));
  const quote = "分析最近日志 logs/app.log";
  const accepted = (text, part = text, start) =>
    diagnosticLogQuoted(file, [{ text, quote: part, start }]);
  assert.ok(accepted("心跳异常时，" + quote, quote, 6));
  assert.ok(accepted("If missing, inspect the logs at 'logs/app.log'."));
  assert.ok(accepted("日报未生成时，检查日志「logs/app.log」。"));
  for (const text of [
    "不要" + quote,
    quote + ".bak",
    "例如" + quote,
    "不用再" + quote,
    "请勿" + quote,
    "不" + quote,
  ])
    assert.equal(accepted(text, quote), false);
  assert.equal(accepted("precheck logs/app.log", "check logs/app.log"), false);
  assert.equal(accepted("分析 a.log，监控 logs/app.log"), false);
  for (const text of [
    "分析 other/logs/app.log",
    "分析 logs/app.log.1",
    "盯着 logs/app.log",
    "分析结果。路径 logs/app.log",
    "Don't analyze logs/app.log",
    "分析日志",
    "logs/app.log",
  ])
    assert.equal(accepted(text), false);
  assert.equal(accepted(quote, quote, 1), false);
});

test("preflight never opens a log, returned text stays out of JSON and snapshots", async (t) => {
  const { options, read } = await fixture(t, "一\r\n二\n未写完");
  const spy = t.mock.method(fs, "open");
  const expected = await inspectDiagnosticLog(options);
  assert.match(expected, /^[a-f0-9]{64}$/u);
  assert.equal(spy.mock.callCount(), 0);
  spy.mock.restore();
  const result = await read({ expected });
  assert.equal(result.identity, expected);
  assert.match(result.version, /^[a-f0-9]{64}$/u);
  assert.equal(result.text, "一\r\n二\n");
  assert.equal(result.lines, 2);
  assert.equal(
    JSON.stringify(result),
    JSON.stringify({ identity: expected, version: result.version, lines: 2 }),
  );
  assert.equal(structuredClone(result).text, undefined);
  assert.equal((await read()).version, result.version);
});

test("bounded complete UTF-8 tail, rejects partial, binary, malformed or empty input", async (t) => {
  const { target, read } = await fixture(t, "超".repeat(4000) + "\nlast\ntrailing");
  assert.equal((await read()).text, "last\n");
  for (const bytes of [
    "",
    " \n",
    "no newline",
    "x".repeat(4096) + "\n",
    "a\0\n",
    Buffer.from([255, 10]),
  ]) {
    await fs.writeFile(target, bytes);
    await assert.rejects(read(), incomplete);
  }
});

test("rotation invalidates binding, append changes version, mutation during review fails closed", async (t) => {
  const { target, read, options } = await fixture(t);
  const expected = await inspectDiagnosticLog(options);
  const first = await read({ expected });
  await fs.appendFile(target, "more\n");
  assert.notEqual((await read({ expected })).version, first.version);
  await assert.rejects(
    read({
      expected,
      sanitize: (value) => {
        require("node:fs").appendFileSync(target, "new\n");
        return value;
      },
    }),
    changed,
  );
  await fs.rename(target, target + ".1");
  await fs.writeFile(target, "new\n");
  await assert.rejects(read({ expected }), changed);
  assert.notEqual(await inspectDiagnosticLog(options), expected);
});

test("no unapproved roots, permissions, file or parent aliases, or canceled reads", async (t) => {
  const { target, read, options } = await fixture(t);
  await assert.rejects(read({ protectedRoots: [options.workspace] }), denied);
  await assert.rejects(read({ signal: AbortSignal.abort() }), { code: "WATCH_CANCELED" });
  await fs.chmod(target, 0);
  await assert.rejects(inspectDiagnosticLog(options), denied);
  await fs.chmod(target, 0o600);
  await fs.link(target, target + ".other");
  await assert.rejects(read(), denied);
  await fs.unlink(target);
  await fs.symlink(target + ".other", target);
  await assert.rejects(read(), denied);
  await fs.unlink(target);
  await fs.rename(target + ".other", target);
  await fs.rename(path.dirname(target), path.dirname(target) + "-real");
  await fs.symlink(path.dirname(target) + "-real", path.dirname(target));
  await assert.rejects(read(), denied);
});

test("sensitive content and sanitizer rejection do not escape as log data or error messages", async (t) => {
  const { read, target, options } = await fixture(t);
  await assert.rejects(read({ sanitize: () => "[redacted]" }), denied);
  const expected = await inspectDiagnosticLog(options);
  for (const value of [
    "Authorization: Bearer dummy",
    "Cookie: test",
    "password=syntheticvalue",
    "-----BEGIN PRIVATE KEY-----",
  ]) {
    await fs.writeFile(target, value + "\n");
    await assert.rejects(
      read({ expected }),
      (error) =>
        error.code === denied.code &&
        !error.message.includes(value) &&
        !error.message.includes(target),
    );
  }
});
