"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  yaml = require("js-yaml");
const {
  readPrivateFile,
  atomicWritePrivateFile,
  recoverInterruptedPrivateFile,
  fsyncPrivateParent,
} = require("./private-file");
const { serviceError } = require("./security");
const { publicUrl } = require("./web-service");
const MAX_DOCUMENT_BYTES = 16384,
  MAX_SCRATCH_BYTES = 4096;
const EMPTY_REVISION = "0".repeat(64);
const { HEARTBEAT } = require("./data/agent-document-templates.json");
const V7_HEARTBEAT = require("./data/heartbeat-v7.json");
const DEFAULT_HEARTBEAT = HEARTBEAT.en.join("\n");
// Recognize older factory bytes when recovering an interrupted atomic write.
const LEGACY_HEARTBEATS = new Set([
  ...Object.values(V7_HEARTBEAT).map((lines) => revision(lines.join("\n"))),
  "fbc561bb2cb521d666dd10a719de4959cf896dc058dfc28c941e93684e68cb7c",
  "7022ca44858a12f19009e0966cfd9f32cbe075c87756df0d11245e121abf7d7b",
  "3e4511883287d782b315d705dea70327cb31fb2cc07d244edc8aa077eec19cc3",
  "da7b86b5af6d7df44890fc39eb2c0abce4f17165899d7f65d54820e34d3b40b6",
]);
function error(code) {
  throw serviceError(
    code,
    code === "PROACTIVE_REVISION_CONFLICT"
      ? "文件已更新，请重新读取"
      : "检查规则文件内容或路径无效",
  );
}
function revision(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}
function meaningful(content) {
  return content
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, "")
    .split(/\r?\n/u)
    .some((line) => {
      const value = line.trim();
      return value && !/^(?:#{1,6}(?:\s|$)|```|~~~|[-*+]\s*(?:\[[ xX]\])?\s*$)/u.test(value);
    });
}
function hasInspirationSection(body) {
  const rules = body.replace(/<!--[\s\S]*?(?:-->|$)/gu, "");
  const heading =
    /^ {0,3}#{1,6}[ \t]+(?:灵感便签状态检查(?:与合并汇报)?|Spark[ \t]*Notes status check)[ \t]*#*[ \t]*$/iu;
  let fence = null;
  for (const line of rules.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        !marker[2].trim()
      )
        fence = null;
    } else if (marker) fence = marker[1];
    else if (heading.test(line)) return true;
  }
  return false;
}
function parseHeartbeat(content) {
  if (
    typeof content !== "string" ||
    !content.isWellFormed() ||
    content.includes("\0") ||
    Buffer.byteLength(content) > MAX_DOCUMENT_BYTES ||
    Buffer.byteLength(JSON.stringify(content)) > 20 * 1024
  )
    error("PROACTIVE_DOCUMENT_INVALID");
  let body = content,
    web = [],
    inspiration;
  if (/^\uFEFF?---\r?\n/u.test(content)) {
    const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content);
    if (!match) error("PROACTIVE_DOCUMENT_INVALID");
    let data;
    try {
      data = yaml.load(match[1], { schema: yaml.JSON_SCHEMA });
    } catch {
      error("PROACTIVE_DOCUMENT_INVALID");
    }
    if (
      !data ||
      Object.getPrototypeOf(data) !== Object.prototype ||
      !Object.keys(data).length ||
      Object.keys(data).some((k) => !["web", "inspiration"].includes(k)) ||
      (Object.hasOwn(data, "web") && (!Array.isArray(data.web) || data.web.length > 4)) ||
      (Object.hasOwn(data, "inspiration") && typeof data.inspiration !== "boolean")
    )
      error("PROACTIVE_DOCUMENT_INVALID");
    inspiration = data.inspiration;
    web = (data.web ?? []).map((source) => {
      const field = source?.kind === "fetch" ? "url" : source?.kind === "search" ? "query" : null;
      if (
        !field ||
        !source ||
        Object.getPrototypeOf(source) !== Object.prototype ||
        Object.keys(source).sort().join() !== [field, "kind"].sort().join() ||
        typeof source[field] !== "string" ||
        !source[field].trim() ||
        source[field].length > (field === "url" ? 4096 : 2000)
      )
        error("PROACTIVE_DOCUMENT_INVALID");
      if (field === "url")
        try {
          publicUrl(source.url);
        } catch {
          error("PROACTIVE_DOCUMENT_INVALID");
        }
      return { kind: source.kind, [field]: source[field] };
    });
    body = content.slice(match[0].length);
  }
  // The saved status-check section predates the YAML opt-in. A reference in a
  // paragraph, example, or comment doesn't declare a source for other checks.
  inspiration ??= hasInspirationSection(body);
  return { body, web, inspiration, empty: !meaningful(body) && web.length === 0 && !inspiration };
}
class HeartbeatDocumentStore {
  // Reads never install rules. A deleted file stays silent.
  constructor({
    paths,
    productStore,
    documentName = "HEARTBEAT.md",
    defaultContent = "",
    parseContent = parseHeartbeat,
  }) {
    if (!["HEARTBEAT.md", "DAILY_REVIEW.md"].includes(documentName))
      error("PROACTIVE_DOCUMENT_INVALID");
    this.paths = paths;
    this.products = productStore;
    this.documentName = documentName;
    this.defaultContent = defaultContent;
    this.parseContent = parseContent;
  }
  file(profileId) {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(profileId) ||
      !this.products.getAgentProfile(profileId)
    )
      error("PROACTIVE_PROFILE_UNAVAILABLE");
    const directory = path.join(this.paths.agentsDir, profileId);
    // Reject symlinked ancestors before either reading or replacing the document.
    for (const parent of [this.paths.agentsDir, directory]) {
      try {
        if (fs.realpathSync(parent) !== parent || !fs.lstatSync(parent).isDirectory())
          error("PROACTIVE_DOCUMENT_INVALID");
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    return path.join(directory, this.documentName);
  }
  installDefault(profileId, locale) {
    if (this.documentName !== "HEARTBEAT.md") error("PROACTIVE_DOCUMENT_INVALID");
    const target = this.file(profileId);
    const content = HEARTBEAT[locale].join("\n");
    const parsed = parseHeartbeat(content);
    if (parsed.body !== content || !parsed.empty) error("PROACTIVE_DOCUMENT_INVALID");
    const options = { trustedRoot: this.paths.trustedRoot };
    const directory = path.dirname(target);
    const staging = path.join(directory, "definition", "initial-heartbeat");
    const pending = fs.lstatSync(staging, { throwIfNoEntry: false });
    let stat = fs.lstatSync(target, { throwIfNoEntry: false });
    // link(2) publishes only a complete, durable document and never replaces
    // an editor's concurrent creation. Finish a previously interrupted link.
    if (pending) {
      const installed = stat && pending.dev === stat.dev && pending.ino === stat.ino;
      if (!pending.isFile() || pending.nlink !== (installed ? 2 : 1))
        error("PROACTIVE_DOCUMENT_INVALID");
      if (!installed) {
        const staged = readPrivateFile(staging, { maxBytes: MAX_DOCUMENT_BYTES });
        if (
          !staged.equals(Buffer.from(content)) &&
          !staged.equals(Buffer.from(V7_HEARTBEAT[locale].join("\n")))
        ) {
          error("PROACTIVE_DOCUMENT_INVALID");
        }
      }
      fs.unlinkSync(staging);
      fsyncPrivateParent(path.dirname(staging));
      if (installed) stat = fs.lstatSync(target);
    }
    if (!stat) {
      atomicWritePrivateFile(staging, content, options);
      try {
        fs.linkSync(staging, target);
        fsyncPrivateParent(directory);
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      } finally {
        fs.unlinkSync(staging);
        fsyncPrivateParent(path.dirname(staging));
      }
      return;
    }
    // v8 resets every regular heartbeat document once, including custom rules.
    if (
      !stat.isFile() ||
      stat.size > MAX_DOCUMENT_BYTES ||
      stat.mode & 0o077 ||
      !(stat.mode & 0o400) ||
      (process.getuid && stat.uid !== process.getuid())
    )
      return;
    let raw;
    try {
      if (
        fs.readdirSync(directory).some((name) => name.startsWith(this.documentName + ".backup-"))
      ) {
        const recover = (after) =>
          recoverInterruptedPrivateFile(target, {
            ...options,
            maxBytes: MAX_DOCUMENT_BYTES,
            replacement: { beforeHashes: LEGACY_HEARTBEATS, after },
          });
        if (
          recover(content) === "uncertain" &&
          recover(V7_HEARTBEAT[locale].join("\n")) === "uncertain"
        )
          return;
        stat = fs.lstatSync(target);
      }
      if (stat.nlink !== 1) return;
      raw = readPrivateFile(target, { maxBytes: MAX_DOCUMENT_BYTES });
    } catch (e) {
      if (["EACCES", "EPERM", "ENOENT"].includes(e.code)) return;
      throw e;
    }
    if (raw.equals(Buffer.from(content))) return;
    atomicWritePrivateFile(target, content, { ...options, expectedIdentity: stat });
  }
  read(profileId) {
    const file = this.file(profileId);
    let content;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(
        readPrivateFile(file, { maxBytes: MAX_DOCUMENT_BYTES }),
      );
    } catch (e) {
      if (e.code === "ENOENT")
        return {
          name: this.documentName,
          content: this.defaultContent,
          revision: EMPTY_REVISION,
          missing: true,
          readOnly: false,
        };
      error("PROACTIVE_DOCUMENT_INVALID");
    }
    // Keep malformed YAML editable after an external edit. Parsing happens on
    // save and before each check; a read grants no execution authority.
    if (
      !content.isWellFormed() ||
      content.includes("\0") ||
      Buffer.byteLength(JSON.stringify(content)) > 20 * 1024
    )
      error("PROACTIVE_DOCUMENT_INVALID");
    return {
      name: this.documentName,
      content,
      revision: revision(content),
      missing: false,
      readOnly: false,
    };
  }
  write(profileId, content, expectedRevision) {
    this.parseContent(content);
    if (
      !/^[a-f0-9]{64}$/u.test(expectedRevision) ||
      this.read(profileId).revision !== expectedRevision
    )
      error("PROACTIVE_REVISION_CONFLICT");
    const file = this.file(profileId);
    recoverInterruptedPrivateFile(file, { trustedRoot: this.paths.trustedRoot });
    if (this.read(profileId).revision !== expectedRevision) error("PROACTIVE_REVISION_CONFLICT");
    atomicWritePrivateFile(file, content, { trustedRoot: this.paths.trustedRoot });
    return this.read(profileId);
  }
}
module.exports = {
  HeartbeatDocumentStore,
  parseHeartbeat,
  meaningful,
  DEFAULT_HEARTBEAT,
  MAX_DOCUMENT_BYTES,
  MAX_SCRATCH_BYTES,
  EMPTY_REVISION,
};
