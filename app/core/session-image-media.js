"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath } = require("node:url");

const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const IMAGE_TYPES = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
  [".bmp", "image/bmp"],
  [".avif", "image/avif"],
]);
const MEDIA_EXTENSIONS = new Set([...IMAGE_TYPES.keys(), ".mp4", ".mov", ".m4v", ".webm"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TOOL_PATH_KEYS = [
  "path",
  "savedPath",
  "saved_path",
  "output_path",
  "outputPath",
  "file",
  "filePath",
  "file_path",
];

function stripSourceLocation(value) {
  return value.replace(/(?::\d+(?::\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/u, "");
}

function isLocalImageLinkTarget(ref) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  if (typeof ref !== "string" || !ref || ref.length > 4096 || /[\x00-\x1f\x7f]/.test(ref))
    return false;
  let value = ref.trim();
  try {
    if (/^file:/i.test(value)) {
      const url = new URL(value);
      if (url.hostname && !LOOPBACK_HOSTS.has(url.hostname)) return false;
      value = fileURLToPath(value);
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//")) {
      return false;
    } else {
      try {
        value = decodeURIComponent(value.replace(/\\([\\()<>])/g, "$1"));
      } catch {
        /* keep literal percent */
      }
    }
  } catch {
    return false;
  }
  value = stripSourceLocation(value);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  if (!value || /[\x00-\x1f\x7f?#]/.test(value)) return false;
  return IMAGE_TYPES.has(path.extname(value).toLowerCase());
}

// Read only explicit image deliveries (images, MEDIA directives, and explicit
// Markdown links to local image files), not paths mentioned in code, user input,
// tool arguments or plain prose. This is separate from output-artifact discovery:
// an Agent may send an existing image without having generated it in this turn.
function imageReferences(text) {
  if (typeof text !== "string") return [];
  const refs = [];
  let fence = null;
  const prose = text
    .split("\n")
    .map((line) => {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (fence) {
        if (
          marker &&
          marker[1][0] === fence[0] &&
          marker[1].length >= fence.length &&
          !marker[2].trim()
        )
          fence = null;
        return "";
      }
      if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
        fence = marker[1];
        return "";
      }
      return /^(?: {4}|\t)/.test(line) ? "" : line;
    })
    .join("\n")
    .replace(/(`+)[\s\S]*?\1(?!`)/g, "");
  for (const match of prose.matchAll(/^[ \t]*MEDIA:[ \t]*(\S[^\n]*?)[ \t]*$/gim))
    refs.push(match[1]);
  // Destinations may have spaces inside <...> or balanced filename parentheses.
  for (const match of prose.matchAll(/(!?)\[(?:\\.|[^\]\[\\\n])*\]\([ \t]*/g)) {
    const isImage = match[1] === "!";
    let index = match.index + match[0].length;
    let dest = null;
    if (prose[index] === "<") {
      const end = prose.indexOf(">", index + 1);
      if (
        end >= 0 &&
        !/[\r\n]/.test(prose.slice(index, end)) &&
        /^[ \t]*(?:["'][^\n]*["'][ \t]*)?\)/.test(prose.slice(end + 1))
      ) {
        dest = prose.slice(index + 1, end);
      }
    } else {
      const start = index;
      let depth = 0;
      for (; index < prose.length; index++) {
        const char = prose[index];
        if (char === "\\") {
          index++;
          continue;
        }
        if (char === "(" && ++depth > 16) break;
        if (char === ")") {
          if (depth === 0) {
            dest = prose.slice(start, index);
            break;
          }
          depth--;
        }
        if (/\s/.test(char)) {
          if (
            depth === 0 &&
            /^[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^\n]*\))[ \t]*\)/.test(prose.slice(index))
          )
            dest = prose.slice(start, index);
          break;
        }
      }
    }
    if (dest !== null && (isImage || isLocalImageLinkTarget(dest))) refs.push(dest);
  }
  const definitions = new Map();
  const label = (value) => value.trim().replace(/\s+/g, " ").toLowerCase();
  for (const match of prose.matchAll(/^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^<>\n]+)>|(\S+))/gm)) {
    if (!definitions.has(label(match[1]))) definitions.set(label(match[1]), match[2] || match[3]);
  }
  for (const match of prose.matchAll(/(!?)\[([^\]\[\n]+)\](?:\[([^\]\[\n]*)\])?(?!\(|:)/g)) {
    const isImage = match[1] === "!";
    const ref = definitions.get(label(match[3] || match[2]));
    if (ref && (isImage || isLocalImageLinkTarget(ref))) refs.push(ref);
  }
  return refs;
}

function resolveImageReference(ref, workspace, runtimeHome, uriEncoded = false) {
  if (
    typeof workspace !== "string" ||
    typeof runtimeHome !== "string" ||
    typeof ref !== "string" ||
    ref.length > 4096 ||
    !ref ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
    /[\x00-\x1f\x7f]/.test(ref)
  )
    return null;
  let value = ref;
  try {
    if (/^file:/i.test(value)) {
      const url = new URL(value);
      if (url.hostname && !LOOPBACK_HOSTS.has(url.hostname)) return null;
      value = fileURLToPath(value);
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//")) return null;
    else if (uriEncoded) value = decodeURIComponent(value.replace(/\\([\\()<>])/g, "$1"));
  } catch {
    return null;
  }
  value = stripSourceLocation(value);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  if (/[\x00-\x1f\x7f]/.test(value) || !IMAGE_TYPES.has(path.extname(value).toLowerCase()))
    return null;
  if (value.startsWith("~/")) return path.resolve(runtimeHome, value.slice(2));
  return path.resolve(workspace, value);
}

function normalizeRelativeSessionRef(ref, uriEncoded = false) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  if (typeof ref !== "string" || !ref || ref.length > 4096 || /[\x00-\x1f\x7f]/.test(ref))
    return null;
  let value = ref.trim();
  if (
    !value ||
    value.startsWith("/") ||
    value.startsWith("~/") ||
    value.startsWith("\\") ||
    value.startsWith("#") ||
    value.startsWith("?") ||
    /^[a-z][a-z0-9+.-]*:/i.test(value)
  )
    return null;
  if (uriEncoded) {
    try {
      value = decodeURIComponent(value.replace(/\\([\\()<>])/g, "$1"));
    } catch {
      return null;
    }
  }
  value = stripSourceLocation(value);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  if (!value || /[\x00-\x1f\x7f\\?#]/.test(value)) return null;
  const stripped = value.replace(/^(?:\.\/)+/u, "");
  if (!stripped || stripped === "." || stripped.startsWith("/")) return null;
  const segments = stripped.split("/");
  if (segments.some((seg) => seg === ".." || seg === ".")) return null;
  const normalized = segments.filter(Boolean).join("/");
  return normalized || null;
}

async function resolveContainedRelativeFile(root, rel, { requireFile = false } = {}) {
  if (typeof root !== "string" || !path.isAbsolute(root) || typeof rel !== "string" || !rel)
    return null;
  let realRoot;
  try {
    realRoot = await fs.promises.realpath(root);
  } catch {
    return null;
  }
  const candidate = path.resolve(realRoot, rel);
  const relativeCandidate = path.relative(realRoot, candidate);
  if (
    !relativeCandidate ||
    relativeCandidate === ".." ||
    relativeCandidate.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeCandidate)
  ) {
    return null;
  }
  let lstat;
  try {
    lstat = await fs.promises.lstat(candidate);
  } catch {
    return null;
  }
  if (lstat.isSymbolicLink()) return null;
  let realTarget;
  try {
    realTarget = await fs.promises.realpath(candidate);
  } catch {
    return null;
  }
  const relativeReal = path.relative(realRoot, realTarget);
  if (
    !relativeReal ||
    relativeReal === ".." ||
    relativeReal.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeReal)
  ) {
    return null;
  }
  if (requireFile && !lstat.isFile()) return null;
  return realTarget;
}

function collectToolPaths(value, out, depth = 0) {
  if (depth > 8 || out.length >= 64 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length <= 64 * 1024 && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
      try {
        collectToolPaths(JSON.parse(trimmed), out, depth + 1);
      } catch {
        /* plain text output */
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectToolPaths(item, out, depth + 1);
    return;
  }
  if (typeof value !== "object") return;
  for (const key of TOOL_PATH_KEYS) {
    if (
      typeof value[key] === "string" &&
      path.isAbsolute(value[key]) &&
      !value[key].includes("\0") &&
      value[key].length <= 4096
    ) {
      out.push(value[key]);
    }
  }
  for (const child of Object.values(value)) {
    if (child && (typeof child === "object" || typeof child === "string"))
      collectToolPaths(child, out, depth + 1);
  }
}

function extractSuccessfulToolPaths(messages) {
  if (!Array.isArray(messages)) return [];
  const paths = [];
  for (const message of messages) {
    if (!message) continue;
    if (message.role === "toolResult" || message.role === "tool") {
      if (message.isError === true || message.is_error === true || message.status === "failed")
        continue;
      collectToolPaths(message.content, paths);
    }
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (!part || !["toolResult", "tool_result"].includes(part.type)) continue;
        if (part.is_error === true || part.isError === true || part.status === "failed") continue;
        collectToolPaths(part.content, paths);
      }
    }
  }
  return [...new Set(paths)];
}

async function resolveToolMatchedMediaPath(rel, { messages, accountHome, requireImage = false }) {
  if (!accountHome || !path.isAbsolute(accountHome) || !Array.isArray(messages)) return null;
  const ext = path.extname(rel).toLowerCase();
  if (requireImage ? !IMAGE_TYPES.has(ext) : !MEDIA_EXTENSIONS.has(ext)) return null;
  let realAccountHome;
  try {
    realAccountHome = await fs.promises.realpath(accountHome);
  } catch {
    return null;
  }
  const suffix = `/${rel}`;
  const candidates = extractSuccessfulToolPaths(messages);
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const candidate = candidates[i];
    const normalizedPosix = candidate.replace(/\\/gu, "/");
    if (!normalizedPosix.endsWith(suffix)) continue;
    const candidateExt = path.extname(candidate).toLowerCase();
    if (requireImage ? !IMAGE_TYPES.has(candidateExt) : !MEDIA_EXTENSIONS.has(candidateExt))
      continue;
    let lstat;
    try {
      lstat = await fs.promises.lstat(candidate);
    } catch {
      continue;
    }
    if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
    let realTarget;
    try {
      realTarget = await fs.promises.realpath(candidate);
    } catch {
      continue;
    }
    const relativeReal = path.relative(realAccountHome, realTarget);
    if (
      !relativeReal ||
      relativeReal === ".." ||
      relativeReal.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativeReal)
    )
      continue;
    return realTarget;
  }
  return null;
}

function matchesImageType(bytes, mimeType) {
  if (mimeType === "image/png")
    return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mimeType === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mimeType === "image/gif") return /^GIF8[79]a/.test(bytes.subarray(0, 6).toString("ascii"));
  if (mimeType === "image/webp")
    return (
      bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WEBP"
    );
  if (mimeType === "image/bmp") return bytes.subarray(0, 2).toString("ascii") === "BM";
  if (mimeType === "image/avif")
    return (
      bytes.subarray(4, 8).toString("ascii") === "ftyp" &&
      /avif|avis/.test(bytes.subarray(8, 40).toString("ascii"))
    );
  return (
    mimeType === "image/svg+xml" &&
    /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!doctype\s+svg[^<>\[\]]*>\s*)?<svg[\s>]/i.test(
      bytes
        .subarray(0, 4096)
        .toString("utf8")
        .replace(/^\uFEFF/, ""),
    )
  );
}

async function readImageFromPath(filePath) {
  const mimeType = IMAGE_TYPES.get(path.extname(filePath).toLowerCase());
  if (!mimeType) return null;
  let handle;
  try {
    // No symlink file, FIFO or directory reads; stat and bytes belong to the same
    // descriptor. Keep binary data out of the Service's bounded JSON protocol.
    handle = await fs.promises.open(
      filePath,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_IMAGE_BYTES) return null;
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) return null;
      offset += result.bytesRead;
    }
    return matchesImageType(bytes, mimeType) ? { bytes, mimeType } : null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

async function readSessionImage({
  messages,
  ref,
  workspace,
  runtimeHome,
  extraRoots = [],
  accountHome = null,
}) {
  const requested = resolveImageReference(ref, workspace, runtimeHome);
  if (!requested || !Array.isArray(messages)) return null;
  const shared = messages.some((message) => {
    if (message?.role !== "assistant") return false;
    const text =
      typeof message.content === "string"
        ? message.content
        : (Array.isArray(message.content) ? message.content : [])
            .filter((part) => part?.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join("\n");
    return imageReferences(text).some(
      (candidate) =>
        resolveImageReference(candidate, workspace, runtimeHome) === requested ||
        resolveImageReference(candidate, workspace, runtimeHome, true) === requested,
    );
  });
  if (!shared) return null;
  const primary = await readImageFromPath(requested);
  if (primary) return primary;
  const rel = normalizeRelativeSessionRef(ref) ?? normalizeRelativeSessionRef(ref, true);
  if (!rel) return null;
  for (const root of Array.isArray(extraRoots) ? extraRoots : []) {
    const candidate = await resolveContainedRelativeFile(root, rel, { requireFile: true });
    if (!candidate) continue;
    const image = await readImageFromPath(candidate);
    if (image) return image;
  }
  const matchedToolPath = await resolveToolMatchedMediaPath(rel, {
    messages,
    accountHome,
    requireImage: true,
  });
  return matchedToolPath ? readImageFromPath(matchedToolPath) : null;
}

async function resolveSessionFile({
  ref,
  workspace,
  extraRoots = [],
  accountHome = null,
  messages = null,
}) {
  const rel = normalizeRelativeSessionRef(ref) ?? normalizeRelativeSessionRef(ref, true);
  if (!rel) return null;
  const inWorkspace = await resolveContainedRelativeFile(workspace, rel);
  if (inWorkspace) return inWorkspace;
  if (!MEDIA_EXTENSIONS.has(path.extname(rel).toLowerCase())) return null;
  for (const root of Array.isArray(extraRoots) ? extraRoots : []) {
    const inExtraRoot = await resolveContainedRelativeFile(root, rel, { requireFile: true });
    if (inExtraRoot) return inExtraRoot;
  }
  return resolveToolMatchedMediaPath(rel, { messages, accountHome, requireImage: false });
}

module.exports = {
  imageReferences,
  resolveImageReference,
  normalizeRelativeSessionRef,
  readSessionImage,
  resolveSessionFile,
  MAX_IMAGE_BYTES,
};
