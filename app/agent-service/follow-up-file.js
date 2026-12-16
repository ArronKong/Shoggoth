"use strict";

const { createHash } = require("node:crypto");
const {
  constants: { O_RDONLY, O_NOFOLLOW, O_NONBLOCK },
} = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { secretReferences } = require("../core/chat-secret-contract");
const { detectSecrets } = require("./secret-detector");
const { digest, fail, validText } = require("./condition-watch-protocol");
const { localPath, identity, sameIdentity } = require("./condition-watch-probe");

const LIMIT = 6 * 1024;
const denied = () => fail("WATCH_SOURCE_DENIED");
const changed = () => fail("WATCH_VERSION_CHANGED");
const incomplete = () => fail("WATCH_EVIDENCE_INCOMPLETE");
const protectedName =
  /^(?:\.|node_modules$|AGENTS\.md$|CLAUDE\.md$|GEMINI\.md$|package\.json$)|credential|password|passwd|passphrase|secret|token|cookie|keychain|private[-_ ]?key|api[-_ ]?key|(?:^|[-_. ])(?:env|netrc|pgpass|auth|oauth|authorization|id_rsa|id_ed25519|id_ecdsa|id_dsa|pem|key|p12|pfx|jks|kdbx|keystore)(?:$|[-_. ])|密码|密碼|口令|密钥|密鑰|令牌/iu;

function normalizeFileSource(source) {
  if (
    !source ||
    Object.getPrototypeOf(source) !== Object.prototype ||
    Object.keys(source).length !== 3 ||
    !["kind", "path", "mode"].every((key) => Object.hasOwn(source, key)) ||
    source.kind !== "workspace_file" ||
    !["extract", "diagnose"].includes(source.mode) ||
    !validText(source.path, 1024)
  )
    fail("WATCH_INVALID");
  const parts = source.path.split("/");
  if (
    parts.length > 64 ||
    parts.some(
      (part) =>
        !validText(part, 255) ||
        part.trim() !== part ||
        /[\\:*?[\]{}|\p{Bidi_Control}]/u.test(part) ||
        protectedName.test(part.normalize("NFKC")),
    )
  )
    denied();
  return { kind: "workspace_file", path: source.path, mode: source.mode };
}

function verifyContent(text, name) {
  if (
    !text.trim() ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text) ||
    Buffer.byteLength(JSON.stringify(text)) > LIMIT
  )
    incomplete();
  if (/\.(?:log|jsonl|ndjson)$/iu.test(name) && !text.endsWith("\n")) incomplete();
  try {
    if (/\.json$/iu.test(name)) JSON.parse(text);
    if (/\.(?:jsonl|ndjson)$/iu.test(name))
      for (const line of text.trimEnd().split("\n")) JSON.parse(line);
  } catch {
    incomplete();
  }
  // Do not redact and then review a different file. Reject the entire version.
  if (
    secretReferences(text).length ||
    /\b(?:authorization|cookie|set-cookie)\s*[:=]|\bBearer\s+\S+|-----BEGIN [^\n]*PRIVATE KEY/iu.test(
      text,
    )
  )
    denied();
  let detection;
  try {
    detection = detectSecrets(text);
  } catch {
    denied();
  }
  if (detection.matches.length || detection.ambiguous.length) denied();
}

function location(source, context) {
  const { workspace, protectedRoots = [], managedWorkspaceRoot, binding } = context;
  const pair = (ids) =>
    Array.isArray(ids) && ids.length === 2 && ids.every((value) => typeof value === "string");
  if (
    typeof workspace !== "string" ||
    workspace === path.parse(workspace).root ||
    (binding != null && (!pair(binding.workspace) || !pair(binding.parent)))
  )
    denied();
  const target = localPath(source, { workspace, protectedRoots, managedWorkspaceRoot });
  return { workspace, target, parent: path.dirname(target), binding: structuredClone(binding) };
}

function metadata(stat, target) {
  if (!stat.isFile() || stat.nlink !== 1n) denied();
  const fileId = digest([...identity(stat), String(stat.birthtimeNs)]);
  const stamp = digest([
    target,
    fileId,
    String(stat.size),
    String(stat.mtimeNs),
    String(stat.ctimeNs),
  ]);
  return { identity: fileId, stamp };
}

async function inspect(where, signal) {
  signal.throwIfAborted();
  const { workspace, parent, target, binding } = where;
  if ((await fs.realpath(workspace)) !== workspace || (await fs.realpath(parent)) !== parent)
    denied();
  const root = await fs.lstat(workspace, { bigint: true });
  const dir = await fs.lstat(parent, { bigint: true });
  if (
    !root.isDirectory() ||
    !dir.isDirectory() ||
    (binding && (!sameIdentity(root, binding.workspace) || !sameIdentity(dir, binding.parent)))
  )
    denied();
  const result = {
    binding: { workspace: identity(root), parent: identity(dir) },
    stamp: null,
    identity: null,
  };
  const entry = await fs.lstat(target, { bigint: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  signal.throwIfAborted();
  return entry ? { ...result, ...metadata(entry, target) } : result;
}

// Do not surface raw file paths or OS messages to a chat, even on failure.
async function guarded(signal, task) {
  signal.throwIfAborted();
  try {
    const result = await task();
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (
      ["WATCH_SOURCE_DENIED", "WATCH_EVIDENCE_INCOMPLETE", "WATCH_VERSION_CHANGED"].includes(
        error.code,
      )
    )
      throw error;
    denied();
  }
}

async function inspectFile(input, context) {
  const where = location(normalizeFileSource(input), context);
  return context.read("file.metadata", (signal) => guarded(signal, () => inspect(where, signal)));
}

async function readStableFile(input, context, stamp) {
  const source = normalizeFileSource(input);
  const where = location(source, context);
  if (!where.binding) denied();
  if (typeof stamp !== "string" || !/^[a-f0-9]{64}$/u.test(stamp)) changed();
  const verify = async (signal) => {
    if ((await inspect(where, signal)).stamp !== stamp) changed();
  };
  const content = await context.read("file.read", (signal) =>
    guarded(signal, async () => {
      await verify(signal);
      // A swapped FIFO must not block this worker. Check the descriptor before
      // reading any bytes, even if the visible path matched a moment earlier.
      const handle = await fs
        .open(where.target, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        .catch((error) => {
          if (error.code === "ENOENT") changed();
          denied();
        });
      try {
        const entry = await handle.stat({ bigint: true });
        if (metadata(entry, where.target).stamp !== stamp) changed();
        if (!entry.size || entry.size > BigInt(LIMIT)) incomplete();
        const bytes = Buffer.alloc(Number(entry.size));
        signal.throwIfAborted();
        if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) changed();
        if (metadata(await handle.stat({ bigint: true }), where.target).stamp !== stamp) changed();
        await verify(signal);
        let text;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          incomplete();
        }
        verifyContent(text, source.path);
        return { text, bytes };
      } finally {
        await handle.close();
      }
    }),
  );
  return context.read("file.hash", (signal) =>
    guarded(signal, async () => {
      const version = createHash("sha256").update(content.bytes).digest("hex");
      await verify(signal);
      return { version, text: content.text };
    }),
  );
}

module.exports = { normalizeFileSource, inspectFile, readStableFile };
