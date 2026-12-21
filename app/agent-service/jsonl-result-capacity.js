"use strict";

const { MESSAGE_BYTES, LARGE_RESULT_BYTES, inlineMediaBytes } = require("./runtime-capacity");

// The wrapper, including any nested request or input, must still fit the
// ordinary budget. Only the decoder's designated output fields are excluded.
function fitsEnvelope(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value)) <= MESSAGE_BYTES;
  } catch {
    return false;
  }
}

// A Pi history page or turn may contain multiple native content lists.
function fitsMessages(bytes, messages) {
  if (bytes <= LARGE_RESULT_BYTES) return true;
  for (const message of messages) {
    bytes -= inlineMediaBytes(message);
    if (bytes <= LARGE_RESULT_BYTES) return true;
  }
  return false;
}

module.exports = { fitsEnvelope, fitsMessages };
