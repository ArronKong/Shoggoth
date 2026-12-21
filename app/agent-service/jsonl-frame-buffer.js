"use strict";

// Search only newly arrived bytes. A complete line in one chunk can be
// consumed directly. Fragmented lines grow geometrically so even a peer
// sending one byte at a time cannot create a list of unbounded fragments.
class JsonlFrameBuffer {
  constructor(limit, tooLarge, extendLimit = null) {
    this.limit = limit;
    this.tooLarge = tooLarge;
    this.extendLimit = extendLimit;
    this.clear();
  }

  clear() {
    this.storage = null;
    this.length = 0;
    this.frameLimit = this.limit;
  }

  take() {
    const bytes = this.storage?.subarray(0, this.length) ?? Buffer.alloc(0);
    this.clear();
    return bytes;
  }

  checkSize(bytes) {
    const length = this.length + bytes.length;
    if (length <= this.frameLimit) return;
    if (this.extendLimit && this.frameLimit === this.limit) {
      // A prefix only grants room to receive the remainder. The decoder
      // still verifies the parsed envelope before dispatching the message.
      const prefix =
        this.length >= 4096
          ? this.storage.subarray(0, 4096)
          : Buffer.concat([
              this.storage?.subarray(0, this.length) ?? Buffer.alloc(0),
              bytes.subarray(0, 4096 - this.length),
            ]);
      this.frameLimit = this.extendLimit(prefix);
      if (length <= this.frameLimit) return;
    }
    this.clear();
    throw this.tooLarge();
  }

  append(bytes) {
    if (!bytes.length) return;
    this.checkSize(bytes);
    const needed = this.length + bytes.length;
    if (!this.storage || this.storage.length < needed) {
      const capacity = Math.min(
        this.frameLimit,
        Math.max(needed, (this.storage?.length ?? 512) * 2),
      );
      const next = Buffer.allocUnsafe(capacity);
      if (this.storage) this.storage.copy(next, 0, 0, this.length);
      this.storage = next;
    }
    this.storage.set(bytes, this.length);
    this.length = needed;
  }

  push(chunk, consume) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let offset = 0;
    for (;;) {
      const newline = bytes.indexOf(0x0a, offset);
      if (newline < 0) {
        this.append(bytes.subarray(offset));
        return;
      }
      let frame = bytes.subarray(offset, newline);
      if (this.length) {
        this.append(frame);
        frame = this.take();
      } else {
        this.checkSize(frame);
        this.clear();
      }
      if (consume(frame) === false) return;
      offset = newline + 1;
    }
  }
}

module.exports = { JsonlFrameBuffer };
