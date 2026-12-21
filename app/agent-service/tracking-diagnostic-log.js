"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const {
  constants: { O_RDONLY, O_NOFOLLOW, O_NONBLOCK },
} = require("node:fs");
const { digest, fail } = require("./condition-watch-protocol");
const { localPath, identity } = require("./condition-watch-probe");
const { normalizeFileSource } = require("./follow-up-file");
const { quotedLiteral } = require("./follow-up-investigation");
const { secretReferences } = require("../core/chat-secret-contract");
const { detectSecrets } = require("./secret-detector");

const LIMIT = 4096;
const denied = () => fail("WATCH_SOURCE_DENIED");
const changed = () => fail("WATCH_VERSION_CHANGED");
const incomplete = () => fail("WATCH_EVIDENCE_INCOMPLETE");

function normalizeDiagnosticLog(input) {
  if (
    !input ||
    Object.getPrototypeOf(input) !== Object.prototype ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, "path")
  )
    fail();
  const source = normalizeFileSource({
    kind: "workspace_file",
    mode: "diagnose",
    path: input.path,
  });
  if (!/\.(?:log|txt|jsonl|ndjson)$/iu.test(source.path)) denied();
  return { path: source.path };
}

// Match in the author's message, not just an excerpt whose edges could
// hide a negation or truncate a longer filename.
function diagnosticLogQuoted(file, excerpts) {
  if (!Array.isArray(excerpts) || typeof file !== "string" || !file) return false;
  return excerpts.some((item) => {
    const { text, quote, start } = item ?? {};
    if (typeof text !== "string" || typeof quote !== "string" || !quotedLiteral(quote, file))
      return false;
    const at = start ?? text.indexOf(quote);
    if (
      !Number.isSafeInteger(at) ||
      at < 0 ||
      !text.startsWith(quote, at) ||
      (start == null && at !== text.lastIndexOf(quote))
    )
      return false;
    const index = quote.indexOf(file);
    if (
      index !== quote.lastIndexOf(file) ||
      !quotedLiteral(text, file) ||
      text.indexOf(file) !== at + index ||
      text.lastIndexOf(file) !== at + index
    )
      return false;
    const prose = text.replace(file, "\0");
    if (
      /别|勿|禁止|不(?:要|必|用|允许|准|可|需|再|希望|分析|排查|诊断|检查|读|看)|无需|取消|停止|仅提醒|只提醒|举例|例如|示例|\b(?:not|never|don['’]t|avoid|stop|cancel|example|without)\b/iu.test(
        prose,
      )
    )
      return false;
    const requested = (value) => {
      const clause = value.split(/[。；！？;!?\n，,]/u).find((part) => part.includes("\0"));
      return (
        clause &&
        !/\.(?:log|txt|jsonl|ndjson)\b/iu.test(clause) &&
        /(?:分析|排查|诊断|检查|核查|\b(?:analy[sz]e|diagnose|investigate|inspect|check|review)\b)[^\0]{0,64}\0|\0[^\0]{0,64}(?:分析|排查|诊断|\b(?:analysis|diagnosis)\b)/iu.test(
          clause,
        ) &&
        (/\.log$/iu.test(file) || /日志|\blogs?\b/iu.test(clause))
      );
    };
    return requested(prose) && requested(quote.replace(file, "\0"));
  });
}

const fileId = (stat) => [...identity(stat), String(stat.birthtimeNs)];
function stamp(stat) {
  if (!stat.isFile() || stat.nlink !== 1n || !(stat.mode & 0o444n)) denied();
  return digest([...fileId(stat), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]);
}

async function inspect({ workspace, target, signal }) {
  signal.throwIfAborted();
  const parent = path.dirname(target);
  if ((await fs.realpath(workspace)) !== workspace || (await fs.realpath(parent)) !== parent)
    denied();
  const root = await fs.lstat(workspace, { bigint: true });
  const dir = await fs.lstat(parent, { bigint: true });
  const file = await fs.lstat(target, { bigint: true });
  if (!root.isDirectory() || !dir.isDirectory()) denied();
  const state = stamp(file);
  signal.throwIfAborted();
  return { identity: digest([workspace, target, fileId(root), fileId(dir), fileId(file)]), state };
}

async function guarded(options, task) {
  const { workspace, protectedRoots = [], managedWorkspaceRoot, signal } = options;
  try {
    const source = normalizeDiagnosticLog({ path: options.path });
    if (!workspace || workspace === path.parse(workspace).root) denied();
    const target = localPath(source, { workspace, protectedRoots, managedWorkspaceRoot });
    const where = { workspace, target, signal };
    const before = await inspect(where);
    const result = await task(where, before);
    const after = await inspect(where);
    if (before.identity !== after.identity || before.state !== after.state) changed();
    return result;
  } catch (error) {
    if (signal?.aborted) fail("WATCH_CANCELED");
    if (
      ["WATCH_VERSION_CHANGED", "WATCH_EVIDENCE_INCOMPLETE", "WATCH_SOURCE_DENIED"].includes(
        error.code,
      )
    )
      throw error;
    denied();
  }
}

async function inspectDiagnosticLog(options) {
  return guarded(options, async ({ target }, before) => {
    await fs.access(target, fs.constants.R_OK);
    return before.identity;
  });
}

function completeLines(bytes, offset, sanitize) {
  // At a nonzero offset the first line may begin mid-codepoint.
  const start = offset ? bytes.indexOf(10) + 1 : 0;
  const end = bytes.lastIndexOf(10) + 1;
  if (end <= start) incomplete();
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, end));
  } catch {
    incomplete();
  }
  if (
    !text.trim() ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]|\r(?!\n)/u.test(text)
  )
    incomplete();
  if (
    secretReferences(text).length ||
    /\b(?:authorization|cookie|set-cookie)["']?\s*[:=]|\bBearer\s+\S+|-----[A-Z]+ [^\n]*PRIVATE KEY/iu.test(
      text,
    )
  )
    denied();
  const detection = detectSecrets(text);
  if (detection.matches.length || detection.ambiguous.length || sanitize(text) !== text) denied();
  return { start, end, text };
}

async function readDiagnosticLog(options) {
  return guarded(options, async ({ target, signal }, before) => {
    if (options.expected !== null && options.expected !== before.identity) changed();
    signal.throwIfAborted();
    const handle = await fs.open(target, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stat = await handle.stat({ bigint: true });
      if (stamp(stat) !== before.state) changed();
      const size = Number(stat.size);
      if (!Number.isSafeInteger(size) || !size) incomplete();
      const offset = Math.max(0, size - LIMIT);
      const bytes = Buffer.alloc(size - offset);
      signal.throwIfAborted();
      if (
        (await handle.read(bytes, 0, bytes.length, offset)).bytesRead !== bytes.length ||
        stamp(await handle.stat({ bigint: true })) !== before.state
      )
        changed();
      const { start, end, text } = completeLines(bytes, offset, options.sanitize);
      const version = digest([before.identity, before.state, offset + start, offset + end, text]);
      // Only the transient review prompt should explicitly take this field.
      return Object.defineProperty(
        { identity: before.identity, version, lines: text.split("\n").length - 1 },
        "text",
        { value: text },
      );
    } finally {
      await handle.close();
    }
  });
}

module.exports = {
  normalizeDiagnosticLog,
  diagnosticLogQuoted,
  inspectDiagnosticLog,
  readDiagnosticLog,
};
