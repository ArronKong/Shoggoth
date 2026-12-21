"use strict";

const {
  MESSAGE_BYTES,
  LARGE_RESULT_BYTES,
  MEDIA_BYTES,
  ENVELOPE_BYTES,
  fitsToolResult,
} = require("./runtime-capacity");

// A separate native-event field carries the bounded original. UI snapshots
// keep their existing limits. Conversation originals retain user information;
// diagnostic redaction and memory admission are separate boundaries.
function contextToolContent(value) {
  try {
    const result = Object.getOwnPropertyDescriptor(value, "output")?.value !== undefined;
    const limit = result ? MEDIA_BYTES : MESSAGE_BYTES + ENVELOPE_BYTES;
    const content = require("./runtime-handle-v1").runtimeData(value, limit);
    const bytes = Buffer.byteLength(JSON.stringify(content));
    if (typeof content?.text === "string") {
      if (Buffer.byteLength(content.text) > MESSAGE_BYTES || bytes > LARGE_RESULT_BYTES) return {};
    } else if (
      result ? !fitsToolResult(bytes, content.output) : bytes > MESSAGE_BYTES - ENVELOPE_BYTES
    )
      return {};
    return { contextTool: content };
  } catch {
    return {};
  }
}
module.exports = { contextToolContent };
