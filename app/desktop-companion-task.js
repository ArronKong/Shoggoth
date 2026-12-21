"use strict";

const { spokenParts } = require("./desktop-companion-voice");
const { checkedVoiceText } = require("./desktop-companion-context");

// An accepted Chat send has its own abort controller. Interrupting a spoken
// acknowledgement must not cancel it. A quick answer can still use the open
// tool response instead of requiring a second audio request.
function createTaskReply({ signal, graceMs = 350, report }) {
  const reply = Promise.withResolvers();
  let pending = false,
    complete = false,
    timer;
  const stop = () => {
    clearTimeout(timer);
    complete = true;
    reply.resolve(undefined);
  };
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  return {
    result: reply.promise,
    accepted() {
      if (timer || complete) return;
      timer = setTimeout(() => {
        pending = true;
        reply.resolve(
          "The task is running in the background. Briefly acknowledge it, then keep talking with the user. Its result will arrive separately. Do not claim success yet.",
        );
      }, graceMs);
    },
    settle(text) {
      if (complete) return;
      complete = true;
      signal.removeEventListener("abort", stop);
      clearTimeout(timer);
      if (!pending) reply.resolve(text);
      else report(text);
    },
  };
}

function reportText(answer, apiKey) {
  try {
    return checkedVoiceText(
      Array.from(spokenParts(answer).join(" ")).slice(0, 1200).join(""),
      apiKey,
    );
  } catch {
    return "";
  }
}

module.exports = { createTaskReply, reportText };
