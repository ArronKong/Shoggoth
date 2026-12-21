"use strict";

const path = require("node:path");
const crypto = require("node:crypto");

// OpenCode 1.19.6 macOS arm64, native executable exercised by the isolated
// Service test. Neither the CLI's version string nor its HTTP schema suffices.
const EXECUTABLE = "caf965f08f58574a79a9b5b579856d1cf443e8ed55d310e3529ddd5ae8cf5698";
const verified = new WeakSet();
async function verifiedBinary(host) {
  if (verified.has(host.runtimeIdentity)) return true;
  const hash = crypto.createHash("sha256");
  for await (const bytes of host.fs.createReadStream(host.runtimeEnvironment.binaryPath))
    hash.update(bytes);
  host.assertRuntimeIdentityCurrent();
  if (hash.digest("hex") !== EXECUTABLE) return false;
  verified.add(host.runtimeIdentity);
  return true;
}

// The permission is only an "edit" with patterns. Require its native tool
// reference, original (untruncated) write input and complete new-file diff
// to describe the very same operation. Never reconstruct bytes from a diff.
function matchWrite(request, messages, active, workspace, refused = false) {
  const index = messages.findIndex((m) => m.info.role === "user" && m.info.id === active.messageId);
  const later = messages.slice(index + 1);
  const first = later[0],
    info = first?.info;
  if (
    index < 0 ||
    !/^per_[A-Za-z0-9]+$/u.test(request.id) ||
    request.permission !== "edit" ||
    request.sessionID !== active.sessionId ||
    messages[index].info.sessionID !== active.sessionId ||
    info?.role !== "assistant" ||
    info.parentID !== active.messageId ||
    info.sessionID !== request.sessionID ||
    info.path?.cwd !== workspace ||
    !path.isAbsolute(info.path.root || "") ||
    info.agent !== "build" ||
    info.id !== request.tool?.messageID ||
    !info.providerID ||
    !info.modelID ||
    (active.model != null && active.model !== info.providerID + "/" + info.modelID) ||
    later.some((m) => m.info.role !== "assistant" || m.info.parentID !== active.messageId) ||
    (!refused && later.length !== 1)
  )
    return null;
  const tools = later.flatMap((m) => m.parts.filter((part) => part.type === "tool"));
  const part = tools[0],
    input = part?.state?.input;
  if (
    tools.length !== 1 ||
    part.tool !== "write" ||
    !part.callID ||
    part.callID !== request.tool.callID ||
    part.messageID !== info.id ||
    part.sessionID !== info.sessionID ||
    !part.id ||
    (refused
      ? part.state.status !== "error" ||
        part.state.error !== "The user rejected permission to use this specific tool call."
      : part.state.status !== "running") ||
    !input ||
    Object.keys(input).sort().join(",") !== "content,filePath" ||
    typeof input.content !== "string" ||
    !input.content ||
    input.content.length > 8000 ||
    typeof input.filePath !== "string" ||
    request.metadata?.filepath !== input.filePath ||
    request.patterns?.length !== 1 ||
    request.patterns[0] !== path.relative(info.path.root, input.filePath)
  )
    return null;
  const file = input.filePath,
    lines = input.content.split("\n");
  const newline = input.content.endsWith("\n");
  if (newline) lines.pop();
  const diff = [
    "Index: " + file,
    "=".repeat(67),
    "--- " + file,
    "+++ " + file,
    "@@ -0,0 +1," + lines.length + " @@",
    ...lines.map((line) => "+" + line),
    ...(newline ? [] : ["\\ No newline at end of file"]),
    "",
  ].join("\n");
  if (diff !== request.metadata.diff) return null;
  return {
    id: JSON.stringify([request.id, info.id, part.id, part.callID]),
    model: info.providerID + "/" + info.modelID,
    args: { file_path: file, content: input.content },
  };
}

module.exports = { matchWrite, verifiedBinary };
