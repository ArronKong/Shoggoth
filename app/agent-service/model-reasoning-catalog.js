"use strict";

const effortId = (value) => typeof value === "string" && /^[a-z][a-z0-9_-]{0,31}$/u.test(value);

// An explicit empty list and an explicit negative both override local compatibility data.
function declaredReasoningOptions(model, { customResponses = false } = {}) {
  const capability = model?.capabilities;
  const reasoning = capability?.reasoning ?? model?.reasoning;
  if (
    model?.reasoning === false ||
    capability?.reasoning === false ||
    reasoning?.supported === false ||
    model?.supports_reasoning === false ||
    capability?.supports_reasoning === false
  )
    return [];
  const efforts =
    capability?.supported_efforts ??
    model?.supported_efforts ??
    model?.supported_reasoning_efforts ??
    reasoning?.supported_efforts ??
    model?.supportedReasoningEfforts ??
    (customResponses
      ? (capability?.supported_reasoning_efforts ??
        capability?.supportedReasoningEfforts ??
        capability?.thinkingOptions)
      : null);
  if (!Array.isArray(efforts)) return null;
  const canDisable =
    capability?.can_disable_reasoning ??
    model?.can_disable_reasoning ??
    reasoning?.can_disable_reasoning;
  const required =
    canDisable === false || reasoning?.mandatory === true || model?.mandatory === true;
  const options = [
    ...new Set(
      efforts
        .map(
          (effort) =>
            effort?.reasoningEffort ??
            (customResponses ? (effort?.reasoning_effort ?? effort?.effort) : null) ??
            effort,
        )
        .filter(effortId),
    ),
  ];
  return (
    required ? options.filter((effort) => effort !== "none" && effort !== "off") : options
  ).slice(0, 16);
}

// OpenAI's /v1/models lists IDs without effort metadata. Only match documented
// Responses IDs on the official API. A relay can give the same ID different semantics.
// https://developers.openai.com/api/docs/guides/deployment-checklist
// https://developers.openai.com/api/docs/models
const OPENAI_RESPONSES_EFFORTS = new Map();
const standard = ["low", "medium", "high"];
const extended = [...standard, "xhigh"];
const maximum = [...extended, "max"];
for (const [levels, ids] of [
  [maximum, ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-astra"]],
  [
    ["none", ...maximum],
    [
      "gpt-6.1-terra",
      "gpt-6-luna",
      "gpt-6-sol",
      "gpt-5.6",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
    ],
  ],
  [
    ["none", ...extended],
    [
      "gpt-5.5",
      "gpt-5.5-2026-04-23",
      "gpt-5.4",
      "gpt-5.4-2026-03-05",
      "gpt-5.4-mini",
      "gpt-5.4-mini-2026-03-17",
      "gpt-5.4-nano",
      "gpt-5.4-nano-2026-03-17",
      "gpt-5.2",
      "gpt-5.2-2025-12-11",
    ],
  ],
  [extended, ["gpt-5.3-codex"]],
  [
    ["none", ...standard],
    ["gpt-5.1", "gpt-5.1-2025-11-13"],
  ],
  [
    ["minimal", ...standard],
    [
      "gpt-5",
      "gpt-5-2025-08-07",
      "gpt-5-mini",
      "gpt-5-mini-2025-08-07",
      "gpt-5-nano",
      "gpt-5-nano-2025-08-07",
    ],
  ],
  [standard, ["o3", "o4-mini"]],
]) {
  for (const id of ids) OPENAI_RESPONSES_EFFORTS.set(id, levels);
}

const MIMO_TOGGLE_MODELS = new Set([
  "mimo-v2.6-pro",
  "mimo-v2.6-flash",
  "mimo-v2.6-pro-ultraspeed",
]);
const RADEON_DEEPSEEK = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
// https://amd-aim.github.io/radeon-cloud-docs/models/overview/#supported-reasoning_effort-values
const RADEON_EFFORTS = new Map([
  ["DeepSeek-V4-Flash", RADEON_DEEPSEEK],
  ["DeepSeek-V4-Flash-Vision-Exp", RADEON_DEEPSEEK],
  ["DeepSeek-V4.1-Flash", RADEON_DEEPSEEK],
  ["GLM-5.3-Flash", ["low", "medium", "high"]],
  ["Qwen3.8-27B", ["low", "medium", "xhigh"]],
  ["Qwen3.8-Flash-Next", ["none", "low", "medium", "xhigh"]],
  ["MiMo-V2.6-Flash", []], // Radeon documents that thinking is always on.
]);
// https://docs.volcengine.com/docs/ark/responses-api-deep-thinking?lang=zh
const ARK_EFFORTS = new Map([
  ["deepseek-v4.1-flash", ["none", "low", "high", "max"]],
  ["deepseek-v4-1-flash-261017", ["none", "low", "high", "max"]],
  ["deepseek-v4-1-flash-260910", ["none", "low", "high", "max"]],
  ["deepseek-v4-1-flash-economy-261017", ["none", "low", "high", "max"]],
  ["glm-5.3-flash", ["low", "high", "max"]],
  ["glm-5-3-flash-260828", ["low", "high", "max"]],
  ["kimi-k3.1-pro", ["low", "high", "max"]],
  ["kimi-k3-1-pro-261024", ["low", "high", "max"]],
  ["doubao-seed-2.1-lite", ["none", "low", "medium", "high"]],
  ["doubao-seed-2-1-lite-260915", ["none", "low", "medium", "high"]],
]);

// The built-in Codex Responses transport and the Hermes adapter have
// different effort support. Only the former uses the OpenAI API table.
function responseReasoningOptions(baseUrl, model, catalog) {
  const declared = catalog?.get(model);
  if (declared != null) return declared;
  if (baseUrl === "https://api.openai.com/v1") {
    const options = OPENAI_RESPONSES_EFFORTS.get(model);
    return options ? [...options] : null;
  }
  return knownEndpointReasoningOptions(baseUrl, model);
}

function knownEndpointReasoningOptions(baseUrl, model, transport = "responses") {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    return null;
  const { hostname } = url;
  const root = url.pathname.replace(/\/+$/u, "");
  if (
    transport === "responses" &&
    ["", "/v1"].includes(root) &&
    (hostname === "xiaomimimo.com" || hostname.endsWith(".xiaomimimo.com")) &&
    MIMO_TOGGLE_MODELS.has(model)
  ) {
    // https://mimo.mi.com/docs/en-US/api/chat/responses-post
    // All enabled effort values have the same effect. Use one representative.
    return ["none", "high"];
  }
  // Radeon publishes these values for Chat Completions. The Responses catalog
  // must supply its own metadata for that transport.
  if (
    transport === "chat-completions" &&
    hostname === "developer.amd.com.cn" &&
    root === "/radeon/api/v1"
  ) {
    const options = RADEON_EFFORTS.get(model);
    return options ? [...options] : null;
  }
  if (
    transport === "responses" &&
    hostname === "ark.cn-beijing.volces.com" &&
    ["/api/v3", "/api/plan/v3"].includes(root)
  ) {
    const options = ARK_EFFORTS.get(model);
    return options ? [...options] : null;
  }
  if (
    hostname === "api.deepseek.com" &&
    ["", "/v1"].includes(root) &&
    (["deepseek-flash", "deepseek-v4-pro"].includes(model) ||
      (transport === "chat-completions" &&
        ["deepseek-v4-flash", "deepseek-v4.1-flash"].includes(model)))
  ) {
    // https://api-docs.deepseek.com/guides/thinking_mode/
    return ["none", "low", "high", "max"];
  }
  return null;
}

module.exports = {
  declaredReasoningOptions,
  effortId,
  knownEndpointReasoningOptions,
  responseReasoningOptions,
};
