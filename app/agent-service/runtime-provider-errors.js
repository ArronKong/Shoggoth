"use strict";

// Classifies a provider failure into a public code. Only provider/CLI error
// text is inspected, never model output. Display details use the separate
// runtime-failure-detail projection; this classifier returns codes only.
const MAX_TEXT_BYTES = 1024 * 1024;
const QUOTA_PATTERN =
  /\b(?:insufficient_quota|usage balance exhausted|free usage exceeded|FreeUsageLimitError|GoUsageLimitError|quota (?:exceeded|exhausted)|usage limit reached)\b|\b402 Payment Required\b/iu;
// A bare "429" also appears in log timestamps; accept it only as a status code.
const RATE_PATTERN =
  /\brate[\s_-]*limit(?:ed|s)?\b|\btoo[\s_-]many[\s_-]requests\b|\bRESOURCE_EXHAUSTED\b|\b(?:status|code|http|error)["'\s:=]{0,4}429\b/iu;
const SETTINGS_PATTERN =
  /\b(?:unsupported(?:_value)?|invalid|not supported)\b[^\r\n]{0,512}\b(?:reasoning[._ -]effort|model_reasoning_effort|service_tier)\b|\b(?:reasoning[._ -]effort|model_reasoning_effort|service_tier)\b[^\r\n]{0,256}\b(?:unsupported|invalid|not supported)\b/iu;
const MODEL_PATTERN =
  /\b(?:model_not_found|unsupported_model)\b|\bmodel\b[^\r\n]{0,256}\b(?:not supported|does not exist|not found|not available|unavailable)\b/iu;
const UPSTREAM_PATTERN =
  /\b(?:upstream_unavailable|server[_ -]?overloaded)\b|\b(?:selected |the )?model\b[^\r\n]{0,128}\bat capacity\b|\b(?:service|server)\b[^\r\n]{0,80}\b(?:overloaded|temporarily unavailable)\b/iu;
const GATEWAY_STATUS_PATTERN =
  /\b(?:HTTP(?:\/\d(?:\.\d)?)?|status(?: code)?)["'\s:=]{0,4}(?:502|503|504)\b/iu;
const ATTACHMENT_PATTERN =
  /\bfile part media type\b[^\r\n]{0,256}\b(?:not supported|unsupported)\b/iu;

function classifyProviderLimit(...texts) {
  let rateLimited = false;
  for (const text of texts) {
    if (
      typeof text !== "string" ||
      text.length === 0 ||
      Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES
    )
      continue;
    if (QUOTA_PATTERN.test(text)) return "RUNTIME_QUOTA_EXHAUSTED";
    if (RATE_PATTERN.test(text)) rateLimited = true;
  }
  return rateLimited ? "RUNTIME_RATE_LIMITED" : null;
}

function classifyProviderFailure(...texts) {
  const limit = classifyProviderLimit(...texts);
  if (limit) return limit;
  const bounded = texts.filter(
    (text) =>
      typeof text === "string" &&
      text.length > 0 &&
      Buffer.byteLength(text, "utf8") <= MAX_TEXT_BYTES,
  );
  // Settings errors can mention the model as well; preserve the actionable cause.
  if (bounded.some((text) => SETTINGS_PATTERN.test(text))) return "RUNTIME_MODEL_SETTINGS_INVALID";
  // A temporary service outage can also say that the model is unavailable.
  if (bounded.some((text) => UPSTREAM_PATTERN.test(text) || GATEWAY_STATUS_PATTERN.test(text)))
    return "RUNTIME_UPSTREAM_UNAVAILABLE";
  if (bounded.some((text) => MODEL_PATTERN.test(text))) return "RUNTIME_MODEL_UNAVAILABLE";
  if (bounded.some((text) => ATTACHMENT_PATTERN.test(text)))
    return "RUNTIME_ATTACHMENT_UNSUPPORTED";
  return null;
}

function classifyProviderFailureDetail(detail, ...texts) {
  const status = Number.isInteger(detail?.httpStatus) ? `HTTP ${detail.httpStatus}` : undefined;
  return classifyProviderFailure(...texts, detail?.message, detail?.upstreamCode, status);
}

function providerRetryAfterMs(value, now = Date.now()) {
  if (typeof value !== "string" || value.length > 128) return null;
  const raw = value.trim();
  const date = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u;
  const delay = /^\d+(?:\.\d+)?$/u.test(raw)
    ? Number(raw) * 1_000
    : date.test(raw)
      ? Date.parse(raw) - now
      : NaN;
  const milliseconds = Math.max(0, Math.ceil(delay));
  return Number.isSafeInteger(milliseconds) ? milliseconds : null;
}

module.exports = {
  classifyProviderFailure,
  classifyProviderFailureDetail,
  classifyProviderLimit,
  providerRetryAfterMs,
};
