"use strict";

// Keep provider payloads, close reasons, credentials and URLs out of both IPC
// and diagnostics. Only these local categories and numeric protocol codes leave.
function serviceFailure(status) {
  const code = String(status ?? "").toLowerCase();
  if (code === "402") return "VOICE_BALANCE";
  if (/rate.limit|quota|resource_exhausted|^429$/.test(code)) return "VOICE_RATE";
  if (/auth|api_key|access|permission|^40[13]$/.test(code)) return "VOICE_AUTH";
  if (/deadline_exceeded|timeout|^408$/.test(code)) return "VOICE_TIMEOUT";
  if (/unavailable|internal|server_error|overloaded|^5\d\d$/.test(code)) return "VOICE_SERVICE";
  return "VOICE_MODEL";
}

function transportFailure(error) {
  const code = error?.code;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "VOICE_DNS";
  if (
    code === "ETIMEDOUT" ||
    code === "ESOCKETTIMEDOUT" ||
    error?.message === "Opening handshake has timed out"
  )
    return "VOICE_TIMEOUT";
  if (/CERT|ERR_TLS_|ERR_SSL_|UNABLE_TO_VERIFY/.test(code)) return "VOICE_TLS";
  return "VOICE_NETWORK";
}

function closeFailure(code, reason) {
  // A 1008 can mean inactivity, access policy or a rejected resumption.
  const detail = String(reason ?? "").slice(0, 256);
  if (/quota|rate.limit|resource_exhausted|\b429\b/i.test(detail)) return "VOICE_RATE";
  if (/api.key|unauth|unauthorized|permission.denied|\b40[13]\b/i.test(detail)) return "VOICE_AUTH";
  if (/inactiv|idle.timeout/i.test(detail)) return "VOICE_IDLE";
  if (code === 1008) return "VOICE_POLICY";
  if ([1002, 1003, 1007, 1009].includes(code)) return "VOICE_MODEL";
  if ([1011, 1012, 1013, 1014].includes(code)) return "VOICE_SERVICE";
  if (code === 1000 || code === 1001) return "VOICE_ENDED";
  return "VOICE_NETWORK";
}

const retryable = new Set([
  "VOICE_NETWORK",
  "VOICE_DNS",
  "VOICE_TIMEOUT",
  "VOICE_SERVICE",
  "VOICE_IDLE",
  "VOICE_ENDED",
  "VOICE_CONGESTED",
  "VOICE_RESUME",
]);
const delays = [300, 900, 2100, 4500, 9000];
function retryDelay(code, attempts) {
  if (!retryable.has(code) || attempts >= delays.length) return;
  if (!attempts && ["VOICE_IDLE", "VOICE_ENDED", "VOICE_RESUME"].includes(code)) return 0;
  return delays[attempts];
}

module.exports = { serviceFailure, transportFailure, closeFailure, retryDelay };
