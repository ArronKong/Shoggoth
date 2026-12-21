"use strict";

const { TextDecoder } = require("node:util");
const { serviceError } = require("./security");

const { JsonlFrameBuffer } = require("./jsonl-frame-buffer");
const { fitsEnvelope } = require("./jsonl-result-capacity");
const {
  MESSAGE_BYTES: DEFAULT_MAX_FRAME_BYTES,
  LARGE_RESULT_BYTES,
  MEDIA_BYTES,
  fitsToolResult,
} = require("./runtime-capacity");
// Streaming peers may run for many turns. Consumed frames do not occupy the
// decoder's buffer, so only an explicitly bounded caller gets a lifetime cap.
const DEFAULT_MAX_STREAM_BYTES = null;

function transportError(code, message) {
  return serviceError(code, message);
}

function plain(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function frameTooLarge() {
  return transportError("DEEPSEEK_HARNESS_FRAME_TOO_LARGE", "DeepSeek frame exceeds its limit");
}

function extendedLimit(prefix) {
  const start = prefix.toString("latin1");
  if (!/"type"\s*:\s*"tool_result"/u.test(start)) return DEFAULT_MAX_FRAME_BYTES;
  return /"contextOutput"\s*:\s*\[/u.test(start) ? MEDIA_BYTES : LARGE_RESULT_BYTES;
}

function largeResult(value, wireBytes) {
  const event = value.event;
  return (
    value.type === "event" &&
    event?.known === true &&
    event.type === "tool_result" &&
    event.method === "deepseek-harness/tool_result" &&
    event.tool?.output != null &&
    fitsToolResult(wireBytes, event.contextOutput) &&
    fitsEnvelope({
      ...value,
      event: {
        ...event,
        contextOutput: undefined,
        tool: event.contextOutput === undefined ? { ...event.tool, output: undefined } : event.tool,
      },
    })
  );
}

class DeepSeekHarnessJsonlDecoder {
  constructor(options = {}) {
    this.maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
    this.maxStreamBytes = options.maxStreamBytes ?? DEFAULT_MAX_STREAM_BYTES;
    if (
      !Number.isSafeInteger(this.maxFrameBytes) ||
      this.maxFrameBytes < 1024 ||
      this.maxFrameBytes > 256 * 1024 * 1024 ||
      (this.maxStreamBytes !== null &&
        (!Number.isSafeInteger(this.maxStreamBytes) ||
          this.maxStreamBytes < this.maxFrameBytes ||
          this.maxStreamBytes > 256 * 1024 * 1024))
    ) {
      throw transportError(
        "DEEPSEEK_HARNESS_DECODER_OPTIONS_INVALID",
        "DeepSeek decoder limits are invalid",
      );
    }
    this.buffer = new JsonlFrameBuffer(
      this.maxFrameBytes,
      frameTooLarge,
      options.maxFrameBytes == null ? extendedLimit : null,
    );
    this.totalBytes = 0;
    this.finished = false;
    this.decoder = new TextDecoder("utf-8", { fatal: true });
  }

  push(chunk) {
    if (this.finished) {
      throw transportError("DEEPSEEK_HARNESS_STREAM_CLOSED", "DeepSeek stream is closed");
    }
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (this.maxStreamBytes !== null) this.totalBytes += incoming.length;
    if (this.maxStreamBytes !== null && this.totalBytes > this.maxStreamBytes) {
      throw transportError(
        "DEEPSEEK_HARNESS_STREAM_TOO_LARGE",
        "DeepSeek stream exceeds its limit",
      );
    }
    const messages = [];
    this.buffer.push(incoming, (frame) => {
      const wireBytes = frame.length;
      if (frame.length > 0 && frame[frame.length - 1] === 0x0d) frame = frame.subarray(0, -1);
      if (frame.length === 0) {
        throw transportError("DEEPSEEK_HARNESS_FRAME_INVALID", "DeepSeek emitted an empty frame");
      }
      let value;
      try {
        value = JSON.parse(this.decoder.decode(frame));
      } catch {
        throw transportError("DEEPSEEK_HARNESS_FRAME_INVALID", "DeepSeek emitted malformed JSON");
      }
      if (!plain(value) || typeof value.type !== "string" || value.type.length === 0) {
        throw transportError(
          "DEEPSEEK_HARNESS_FRAME_INVALID",
          "DeepSeek emitted an invalid message",
        );
      }
      if (wireBytes > this.maxFrameBytes && !largeResult(value, wireBytes)) throw frameTooLarge();
      messages.push(value);
    });
    return messages;
  }

  finish() {
    if (this.finished) return [];
    this.finished = true;
    if (this.buffer.length !== 0) {
      this.buffer.clear();
      throw transportError("DEEPSEEK_HARNESS_FRAME_TRUNCATED", "DeepSeek stream ended mid-frame");
    }
    return [];
  }
}

function encodeDeepSeekHarnessMessage(value) {
  if (!plain(value) || typeof value.type !== "string" || value.type.length === 0) {
    throw transportError("DEEPSEEK_HARNESS_COMMAND_INVALID", "DeepSeek command is invalid");
  }
  const encoded = `${JSON.stringify(value)}\n`;
  if (Buffer.byteLength(encoded, "utf8") > DEFAULT_MAX_FRAME_BYTES) {
    throw transportError(
      "DEEPSEEK_HARNESS_COMMAND_TOO_LARGE",
      "DeepSeek command exceeds its limit",
    );
  }
  return encoded;
}

module.exports = {
  DEFAULT_MAX_FRAME_BYTES,
  DEFAULT_MAX_STREAM_BYTES,
  DeepSeekHarnessJsonlDecoder,
  encodeDeepSeekHarnessMessage,
};
