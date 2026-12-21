"use strict";

const { serviceError } = require("./security");

const { JsonlFrameBuffer } = require("./jsonl-frame-buffer");
const { fitsEnvelope, fitsMessages } = require("./jsonl-result-capacity");
const {
  MESSAGE_BYTES: DEFAULT_MAX_FRAME_BYTES,
  LARGE_RESULT_BYTES,
  MEDIA_BYTES,
} = require("./runtime-capacity");
// Streaming peers may run for many turns. Consumed frames do not occupy the
// decoder's buffer, so only an explicitly bounded caller gets a lifetime cap.
const DEFAULT_MAX_STREAM_BYTES = null;

function rpcError(code, message) {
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

function validatePiRpcMessage(value) {
  return (
    plain(value) &&
    typeof value.type === "string" &&
    value.type.length > 0 &&
    value.type.length <= 128 &&
    value.type.isWellFormed() &&
    !value.type.includes("\0")
  );
}

function frameTooLarge() {
  return rpcError("PI_RPC_FRAME_TOO_LARGE", "Pi RPC frame exceeds its limit");
}

function extendedLimit(prefix) {
  const start = prefix.toString("latin1");
  if (/"type"\s*:\s*"message_update"/u.test(start)) return LARGE_RESULT_BYTES;
  return /"type"\s*:\s*"(?:tool_execution_end|tool_execution_update|message_start|message_end|turn_end|agent_end)"/u.test(
    start,
  ) || /"command"\s*:\s*"get_messages"/u.test(start)
    ? MEDIA_BYTES
    : DEFAULT_MAX_FRAME_BYTES;
}

function largeResult(value, bytes) {
  if (
    value.type === "message_update" &&
    value.message?.role === "assistant" &&
    value.assistantMessageEvent?.partial?.role === "assistant"
  ) {
    // Pi repeats the growing assistant snapshot in both message and
    // partial. Only deltas are consumed until the canonical message_end.
    const update = { ...value.assistantMessageEvent };
    delete update.partial;
    if (!fitsEnvelope({ ...value, message: undefined, assistantMessageEvent: update }))
      return false;
    delete value.message;
    value.assistantMessageEvent = update;
    return true;
  }
  if (
    value.type === "response" &&
    value.command === "get_messages" &&
    value.success === true &&
    Array.isArray(value.data?.messages)
  ) {
    return (
      fitsEnvelope({ ...value, data: { ...value.data, messages: undefined } }) &&
      fitsMessages(bytes, value.data.messages)
    );
  }
  if (value.type === "agent_end" && Array.isArray(value.messages)) {
    return fitsEnvelope({ ...value, messages: undefined }) && fitsMessages(bytes, value.messages);
  }
  if (value.type === "turn_end" && Array.isArray(value.toolResults)) {
    return (
      fitsEnvelope({ ...value, toolResults: undefined }) && fitsMessages(bytes, value.toolResults)
    );
  }
  if (
    ["tool_execution_end", "tool_execution_update"].includes(value.type) &&
    typeof value.toolCallId === "string"
  ) {
    const key = value.type === "tool_execution_end" ? "result" : "partialResult";
    return (
      value[key] != null &&
      fitsEnvelope({ ...value, [key]: undefined }) &&
      fitsMessages(bytes, [value[key]])
    );
  }
  if (
    ["message_start", "message_end"].includes(value.type) &&
    value.message?.role === "toolResult"
  ) {
    return fitsEnvelope({ ...value, message: undefined }) && fitsMessages(bytes, [value.message]);
  }
  return false;
}

class PiRpcJsonlDecoder {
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
      throw rpcError("PI_RPC_DECODER_OPTIONS_INVALID", "Pi RPC decoder limits are invalid");
    }
    this.buffer = new JsonlFrameBuffer(
      this.maxFrameBytes,
      frameTooLarge,
      options.maxFrameBytes == null ? extendedLimit : null,
    );
    this.totalBytes = 0;
    this.finished = false;
    this.textDecoder = new TextDecoder("utf-8", { fatal: true });
  }

  push(chunk) {
    if (this.finished) throw rpcError("PI_RPC_STREAM_CLOSED", "Pi RPC stream is closed");
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (this.maxStreamBytes !== null) this.totalBytes += incoming.length;
    if (this.maxStreamBytes !== null && this.totalBytes > this.maxStreamBytes) {
      throw rpcError("PI_RPC_STREAM_TOO_LARGE", "Pi RPC stream exceeds its limit");
    }
    const messages = [];
    this.buffer.push(incoming, (frame) => {
      const wireBytes = frame.length;
      if (frame.length > 0 && frame[frame.length - 1] === 0x0d) frame = frame.subarray(0, -1);
      if (frame.length === 0)
        throw rpcError("PI_RPC_FRAME_INVALID", "Pi RPC emitted an empty frame");
      let value;
      try {
        value = JSON.parse(this.textDecoder.decode(frame));
      } catch {
        throw rpcError("PI_RPC_FRAME_INVALID", "Pi RPC emitted malformed JSON");
      }
      if (!validatePiRpcMessage(value)) {
        throw rpcError("PI_RPC_FRAME_INVALID", "Pi RPC emitted an invalid message");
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
      throw rpcError("PI_RPC_FRAME_TRUNCATED", "Pi RPC stream ended mid-frame");
    }
    return [];
  }
}

function encodePiRpcCommand(value) {
  if (!plain(value) || typeof value.type !== "string" || value.type.length === 0) {
    throw rpcError("PI_RPC_COMMAND_INVALID", "Pi RPC command is invalid");
  }
  const encoded = `${JSON.stringify(value)}\n`;
  if (Buffer.byteLength(encoded, "utf8") > DEFAULT_MAX_FRAME_BYTES) {
    throw rpcError("PI_RPC_COMMAND_TOO_LARGE", "Pi RPC command exceeds its limit");
  }
  return encoded;
}

module.exports = {
  DEFAULT_MAX_FRAME_BYTES,
  DEFAULT_MAX_STREAM_BYTES,
  PiRpcJsonlDecoder,
  encodePiRpcCommand,
  validatePiRpcMessage,
};
