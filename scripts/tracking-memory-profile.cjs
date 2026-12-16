"use strict";
// Opt-in allocation diagnosis. Keep this separate from the timing benchmark:
// sampling also tracks objects that V8 collects during each scenario.
const { Session } = require("node:inspector");
const path = require("node:path");

module.exports = async function startProfile() {
  const session = new Session();
  session.connect();
  const post = (method, args) =>
    new Promise((resolve, reject) =>
      session.post("HeapProfiler." + method, args, (error, result) =>
        error ? reject(error) : resolve(result),
      ),
    );
  await post("startSampling", {
    samplingInterval: 128 * 1024,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  return async () => {
    try {
      const { profile } = await post("stopSampling");
      const entries = [];
      const bySource = new Map();
      const visit = function visit({ callFrame, selfSize, children }, stack) {
        const frame =
          callFrame.functionName +
          "@" +
          path.basename(callFrame.url) +
          ":" +
          (callFrame.lineNumber + 1);
        const trace = [frame, ...stack].slice(0, 8);
        if (selfSize) {
          entries.push({ bytes: selfSize, trace });
          const source =
            trace
              .find((item) => /\.(?:js|cjs):\d+$/u.test(item))
              ?.split("@")
              .at(-1)
              .split(":")[0] ?? "other";
          bySource.set(source, (bySource.get(source) ?? 0) + selfSize);
        }
        for (const child of children) visit(child, trace);
      };
      visit(profile.head, []);
      return {
        sampledBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
        bySource: Object.fromEntries([...bySource].sort((a, b) => b[1] - a[1])),
        largest: entries.sort((a, b) => b.bytes - a.bytes).slice(0, 20),
      };
    } finally {
      session.disconnect();
    }
  };
};
