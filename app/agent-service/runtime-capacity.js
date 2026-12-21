"use strict";

// Per message, never per session. Larger budgets require a known history,
// tool-result or media envelope. Model inputs and IPC have separate limits.
const limits = require("./runtime-capacity.json");
const MiB = 1024 * 1024;
const MESSAGE_BYTES = limits.messageMiB * MiB;
const LARGE_RESULT_BYTES = limits.largeResultMiB * MiB;
const MEDIA_BYTES = limits.mediaMiB * MiB;
const ENVELOPE_BYTES = 128 * 1024;

// Called on validated plain data only, and only on the large-result path.
// Count inline media, never tool arguments, file paths or arbitrary strings.
function inlineMediaBytes(output) {
  let bytes = 0;
  const mime = /^(?:image|audio|video)\/[\w.+-]+$/u;
  const encoded = /^[A-Za-z0-9+/]+={0,2}$/u;
  function part(block) {
    const item = block?.type === "content" ? block.content : block;
    if (!item || typeof item !== "object") return;
    if (
      item.type === "file" &&
      typeof item.mime === "string" &&
      mime.test(item.mime) &&
      typeof item.url === "string" &&
      item.url.startsWith(`data:${item.mime};base64,`)
    ) {
      const data = item.url.slice(item.url.indexOf(",") + 1);
      if (data.length % 4 === 0 && encoded.test(data)) bytes += data.length;
    } else if (["image", "audio", "video"].includes(item.type)) {
      const source = item.source?.type === "base64" ? item.source : item;
      const type = source.media_type ?? source.mimeType;
      if (
        typeof type === "string" &&
        type.startsWith(item.type + "/") &&
        mime.test(type) &&
        typeof source.data === "string" &&
        source.data.length % 4 === 0 &&
        encoded.test(source.data)
      )
        bytes += source.data.length;
    }
  }
  if (Array.isArray(output)) output.forEach(part);
  else if (output && typeof output === "object") {
    part(output);
    if (Array.isArray(output.content)) output.content.forEach(part);
    if (Array.isArray(output.attachments)) output.attachments.forEach(part);
  }
  return bytes;
}

function fitsToolResult(bytes, output) {
  return (
    bytes <= LARGE_RESULT_BYTES ||
    (bytes <= MEDIA_BYTES && bytes - inlineMediaBytes(output) <= LARGE_RESULT_BYTES)
  );
}

// Only for an event already checked by validateRuntimeEvent. Its ordinary
// fields and the media portion of a tool result have separate checks there.
function pluginEventLimit(event) {
  if (event.type === "tool_result" && event.contextTool) return MEDIA_BYTES;
  if (["text", "text_delta", "reasoning", "reasoning_delta"].includes(event.type))
    return MESSAGE_BYTES + ENVELOPE_BYTES;
  return MESSAGE_BYTES;
}

module.exports = Object.freeze({
  MESSAGE_BYTES,
  LARGE_RESULT_BYTES,
  MEDIA_BYTES,
  ENVELOPE_BYTES,
  inlineMediaBytes,
  fitsToolResult,
  pluginEventLimit,
});
