"use strict";
const fs = require("node:fs"),
  path = require("node:path");
const { promisify } = require("node:util");
async function spokenSample(root, text, rate = 16000) {
  const file = path.join(root, "sample.wav");
  await promisify(require("node:child_process").execFile)(
    "/usr/bin/say",
    ["-v", "Tingting", "--file-format=WAVE", "--data-format=LEI16@" + rate, "-o", file, text],
    { timeout: 15000 },
  );
  const data = fs.readFileSync(file);
  for (let i = 12; i + 8 <= data.length; ) {
    const n = data.readUInt32LE(i + 4);
    if (data.toString("ascii", i, i + 4) === "data") return data.subarray(i + 8, i + 8 + n);
    i += 8 + n + (n % 2);
  }
  throw new Error();
}
module.exports = { spokenSample };
