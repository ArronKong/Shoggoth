"use strict";

const { randomUUID } = require("node:crypto");
const { rpcError } = require("./codex-rpc-safety");

const MIN_INLINE_BYTES = 16 * 1024;
// Separate wire ceiling for a malformed or never-ending result. The buffer,
// JSON parser, normal RPC messages and outgoing writes still use the normal limit.
const {
  MESSAGE_BYTES,
  LARGE_RESULT_BYTES,
  MEDIA_BYTES: MAX_IMAGE_WIRE_BYTES,
  inlineMediaBytes,
} = require("./runtime-capacity");
const { fitsEnvelope } = require("./jsonl-result-capacity");
const ENCODED = /^[A-Za-z0-9+/]+={0,2}$/u;
const OMITTED = "[image data omitted]";
const tooLarge = () => rpcError("RPC_FRAME_TOO_LARGE", "Codex JSONL frame exceeded its byte limit");

// A prefix can reserve space, but cannot authorize a message. Check the
// matching pending request or the actual completed tool after JSON decoding.
function mediaBytes(item) {
  if (item?.type === "mcpToolCall") return inlineMediaBytes(item.result);
  if (item?.type === "dynamicToolCall") return inlineMediaBytes(item.contentItems);
  return 0;
}

function isLargeResult(message, methodFor, bytes) {
  if (!message || typeof message !== "object" || Object.hasOwn(message, "error")) return false;
  if (Object.hasOwn(message, "id")) {
    if (Object.hasOwn(message, "method") || !message.result) return false;
    const method = methodFor(message.id);
    if (["thread/items/list", "thread/turns/list"].includes(method)) {
      if (
        !Array.isArray(message.result.data) ||
        !fitsEnvelope({ ...message, result: { ...message.result, data: undefined } })
      )
        return false;
      if (bytes <= LARGE_RESULT_BYTES) return true;
      if (method !== "thread/items/list") return false;
      for (const entry of message.result.data) bytes -= mediaBytes(entry?.item);
      return bytes <= LARGE_RESULT_BYTES;
    }
    return (
      bytes <= LARGE_RESULT_BYTES &&
      ["thread/read", "thread/resume"].includes(method) &&
      Array.isArray(message.result.thread?.turns) &&
      fitsEnvelope({
        ...message,
        result: { ...message.result, thread: { ...message.result.thread, turns: undefined } },
      })
    );
  }
  if (message.method !== "item/completed") return false;
  const item = message.params?.item;
  const field = {
    commandExecution: "aggregatedOutput",
    mcpToolCall: "result",
    dynamicToolCall: "contentItems",
  }[item?.type];
  return (
    typeof field === "string" &&
    Object.hasOwn(item, field) &&
    (bytes <= LARGE_RESULT_BYTES || bytes - mediaBytes(item) <= LARGE_RESULT_BYTES) &&
    fitsEnvelope({
      ...message,
      params: { ...message.params, item: { ...item, [field]: undefined } },
    })
  );
}

// Only native image results can use the file reference instead of the inline
// bytes. Never walk arbitrary tool arguments, approval requests or error data.
function visitImages(message, methodFor, visit) {
  const item = (value) => {
    if (value?.type === "imageGeneration") visit(value);
  };
  const turn = (value) => {
    if (Array.isArray(value?.items)) value.items.forEach(item);
  };
  const thread = (value) => {
    if (Array.isArray(value?.turns)) value.turns.forEach(turn);
  };
  if (!message || typeof message !== "object") return;
  if (!Object.hasOwn(message, "id")) {
    const params = message.params;
    switch (message.method) {
      case "rawResponseItem/completed":
        if (params?.item?.type === "image_generation_call") visit(params.item);
        break;
      case "item/started":
      case "item/completed":
        item(params?.item);
        break;
      case "turn/started":
      case "turn/completed":
        turn(params?.turn);
        break;
      case "thread/started":
        thread(params?.thread);
        break;
    }
    return;
  }
  if (Object.hasOwn(message, "method") || Object.hasOwn(message, "error")) return;
  const result = message.result;
  switch (methodFor(message.id)) {
    case "thread/items/list":
      if (Array.isArray(result?.data))
        result.data.forEach((entry) => {
          item(entry?.item);
        });
      break;
    case "thread/turns/list":
      if (Array.isArray(result?.data)) result.data.forEach(turn);
      break;
    case "thread/read":
    case "thread/start":
    case "thread/resume":
      thread(result?.thread);
      break;
    case "turn/start":
      turn(result?.turn);
      break;
  }
}

// Only used when a frame is about to overflow. Locate literal base64 strings
// in tagged objects, ignoring quoted JSON in ordinary text and nested tool
// arguments. JSON.parse and visitImages must still verify each candidate.
function imageSpans(source) {
  const spans = [],
    stack = [];
  const tokens = /"(type|result)"[ \t\r]*:[ \t\r]*"|[{}"]/gu;
  let token;
  // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
  // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
  while ((token = tokens.exec(source))) {
    if (token[0] === "{") {
      if (stack.length >= 128) throw tooLarge();
      stack.push({});
    } else if (token[0] === "}") {
      stack.pop();
    } else {
      const start = tokens.lastIndex;
      let end = source.indexOf('"', start);
      while (end >= 0 && source[end - 1] === "\\") {
        let i = end - 1;
        while (source[i] === "\\") i--;
        if ((end - 1 - i) % 2 === 0) break;
        end = source.indexOf('"', end + 1);
      }
      tokens.lastIndex = end < 0 ? source.length : end + 1;
      const owner = stack.at(-1);
      if (!owner || !token[1]) continue;
      if (token[1] === "type") {
        const type = source.slice(start, end);
        owner.image = type === "imageGeneration" || type === "image_generation_call";
      } else {
        const data = source.slice(start, end < 0 ? source.length : end);
        if (data.length >= (end < 0 ? 64 : MIN_INLINE_BYTES) && ENCODED.test(data)) {
          spans.push({ owner, start, end });
        }
      }
    }
  }
  return spans.filter((span) => span.owner.image);
}

// Codex stores generated images itself, but repeats the base64 in notifications
// and history pages. Keep the normal JSON budget even when one image spans many
// reads. A provisional omission must subsequently match an exact protocol slot.
class CodexImageFrame {
  constructor(limit) {
    if (!Number.isSafeInteger(limit) || limit <= 0)
      throw new RangeError("Invalid Codex frame limit");
    this.limit = limit;
    this.bufferLimit = limit;
    this.buffer = Buffer.alloc(0);
    this.length = 0;
    this.omissions = new Set();
    this.skipping = false;
    this.wireBytes = 0;
  }

  append(bytes) {
    this.wireBytes += bytes.length;
    if (this.wireBytes > Math.max(this.limit, MAX_IMAGE_WIRE_BYTES)) throw tooLarge();
    while (bytes.length) {
      if (this.skipping) {
        const end = bytes.indexOf(34);
        const part = end < 0 ? bytes : bytes.subarray(0, end);
        const body = part.toString("latin1");
        if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(body) || (this.padding && /[^=]/u.test(body)))
          throw tooLarge();
        this.padding += body.endsWith("==") ? 2 : Number(body.endsWith("="));
        if (this.padding > 2) throw tooLarge();
        if (end < 0) return;
        this.skipping = false;
        bytes = bytes.subarray(end); // retain the closing JSON quote
      }
      if (this.length === this.bufferLimit) {
        // Compact referenced images first. A mixed history page may still
        // need the full history budget after an earlier image was removed.
        if (
          (this.buffer.includes('"imageGeneration"') ||
            this.buffer.includes('"image_generation_call"')) &&
          this._compact()
        )
          continue;
        if (this.limit !== MESSAGE_BYTES) throw tooLarge();
        if (
          this.bufferLimit === MESSAGE_BYTES &&
          /"(?:id|method)"[ \t]*:/u.test(this.buffer.toString("latin1", 0, 4096))
        ) {
          this.bufferLimit = LARGE_RESULT_BYTES;
        } else if (
          this.bufferLimit === LARGE_RESULT_BYTES &&
          (this.buffer.includes('"mcpToolCall"') || this.buffer.includes('"dynamicToolCall"'))
        ) {
          this.bufferLimit = MAX_IMAGE_WIRE_BYTES;
        } else throw tooLarge();
        continue;
      }
      const count = Math.min(bytes.length, this.bufferLimit - this.length);
      if (this.length + count > this.buffer.length) {
        const size = Math.min(
          this.bufferLimit,
          Math.max(this.length + count, this.buffer.length * 2, 4096),
        );
        const next = Buffer.allocUnsafe(size);
        this.buffer.copy(next, 0, 0, this.length);
        this.buffer = next;
      }
      bytes.copy(this.buffer, this.length, 0, count);
      this.length += count;
      bytes = bytes.subarray(count);
    }
  }

  _compact() {
    // Latin-1 is a byte-for-byte view. Decode UTF-8 strictly only after the
    // frame is complete, including when a multi-byte character straddles reads.
    const source = this.buffer.toString("latin1", 0, this.length);
    let from = 0,
      compact = "";
    for (const { start, end } of imageSpans(source)) {
      const marker = randomUUID();
      this.omissions.add(marker);
      compact += source.slice(from, start) + marker;
      from = end < 0 ? source.length : end;
      if (end < 0) {
        this.skipping = true;
        this.padding = source.endsWith("==") ? 2 : Number(source.endsWith("="));
      }
    }
    compact += source.slice(from);
    if (compact.length >= this.length) return false;
    this.length = this.buffer.write(compact, 0, "latin1");
    return true;
  }

  finish(decoder, methodFor) {
    if (!this.length || this.skipping)
      throw rpcError("RPC_MALFORMED_JSONL", "Incomplete Codex JSONL frame");
    let text, message;
    try {
      text = decoder.decode(this.buffer.subarray(0, this.length));
    } catch {
      throw rpcError("RPC_MALFORMED_UTF8", "Codex emitted invalid UTF-8");
    }
    try {
      message = JSON.parse(text);
    } catch {
      throw rpcError("RPC_MALFORMED_JSONL", "Codex emitted malformed JSONL");
    }
    if (this.length > this.limit && !isLargeResult(message, methodFor, this.length))
      throw tooLarge();
    visitImages(message, methodFor, (item) => {
      const data = item.result;
      if (typeof data !== "string") return;
      // A small result without a file reference may be the only copy visible
      // to a history importer. The raw completion notification is a duplicate.
      const referenced =
        (typeof item.savedPath === "string" && item.savedPath.length > 0) ||
        (typeof item.fileId === "string" && item.fileId.length > 0);
      if (!referenced && item.type !== "image_generation_call") return;
      if (
        this.omissions.delete(data) ||
        (referenced && data.length >= MIN_INLINE_BYTES && ENCODED.test(data))
      ) {
        // Preserve savedPath, fileId, failure and all identity fields. The
        // pinned schema requires a string result when there is no fileId.
        item.result = OMITTED;
      }
    });
    if (this.omissions.size) throw tooLarge();
    this.length = 0;
    this.bufferLimit = this.limit;
    this.wireBytes = 0;
    if (this.buffer.length > 64 * 1024) this.buffer = Buffer.alloc(0);
    return message;
  }
}

module.exports = { CodexImageFrame };
