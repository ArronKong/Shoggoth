"use strict";

const { effortId: level } = require("./model-reasoning-catalog");

const own = (value, key) => Object.getOwnPropertyDescriptor(value || {}, key)?.value;
const plain = (value) => value && Object.getPrototypeOf(value) === Object.prototype;
const tier = (value) => value === null || ["fast", "priority"].includes(value);
const ORDERED_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const EFFORT_ALIASES = new Map([
  ["extra_high", "xhigh"],
  ["maximum", "max"],
]);

function conversationThinkingDefault(capabilities) {
  const options = capabilities?.thinkingOptions ?? [];
  const ranked = new Map();
  for (const option of options) {
    const rank = ORDERED_EFFORTS.indexOf(EFFORT_ALIASES.get(option) ?? option);
    if (rank >= 0 && (!ranked.has(rank) || option === capabilities.thinkingDefault))
      ranked.set(rank, option);
  }
  const levels = [...ranked.entries()].sort(([a], [b]) => b - a);
  return (levels[1] ?? levels[0])?.[1] ?? capabilities?.thinkingDefault ?? null;
}

function validModelSettings(value) {
  return (
    plain(value) &&
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, "thinkingLevel") &&
    Object.hasOwn(value, "serviceTier") &&
    (value.thinkingLevel === null || level(value.thinkingLevel)) &&
    tier(value.serviceTier)
  );
}

function validModelSettingsPatch(value) {
  return (
    plain(value) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((key) => key === "thinkingLevel" || key === "fastMode") &&
    (!Object.hasOwn(value, "thinkingLevel") ||
      value.thinkingLevel === null ||
      level(value.thinkingLevel)) &&
    (!Object.hasOwn(value, "fastMode") || typeof value.fastMode === "boolean")
  );
}

function validModelCapabilities(value) {
  return (
    plain(value) &&
    Object.keys(value).length === 3 &&
    Array.isArray(value.thinkingOptions) &&
    value.thinkingOptions.length <= 16 &&
    value.thinkingOptions.every(level) &&
    new Set(value.thinkingOptions).size === value.thinkingOptions.length &&
    (value.thinkingDefault === null || value.thinkingOptions.includes(value.thinkingDefault)) &&
    tier(value.fastTier)
  );
}

// Preserve only capabilities advertised by the runtime; never infer speed or
// effort support from a model name. Hosts may supply the normalized shape.
function modelCapabilities(model) {
  const supplied = own(model, "capabilities");
  if (validModelCapabilities(supplied)) return structuredClone(supplied);
  const efforts = own(model, "supportedReasoningEfforts");
  const thinkingOptions = Array.isArray(efforts)
    ? [...new Set(efforts.map((option) => own(option, "reasoningEffort")).filter(level))]
    : [];
  const advertisedDefault = own(model, "defaultReasoningEffort");
  const tiers = own(model, "serviceTiers");
  const legacyTiers = own(model, "additionalSpeedTiers");
  const ids =
    Array.isArray(tiers) && tiers.length > 0
      ? tiers.map((item) => own(item, "id"))
      : Array.isArray(legacyTiers)
        ? legacyTiers
        : [];
  return {
    thinkingOptions,
    thinkingDefault: thinkingOptions.includes(advertisedDefault) ? advertisedDefault : null,
    fastTier: ids.includes("fast") ? "fast" : ids.includes("priority") ? "priority" : null,
  };
}

function settingsForModelSwitch(session, capabilities) {
  const previous = (session.nextRuntimeSelection?.modelSettings ?? session.modelSettings)
    ?.thinkingLevel;
  const options = capabilities?.thinkingOptions ?? [];
  let thinkingLevel = null;
  if (options.includes(previous)) {
    thinkingLevel = previous;
  } else if (previous === "off" && options.includes("none")) {
    thinkingLevel = "none";
  } else if (previous === "none" && options.includes("off")) {
    thinkingLevel = "off";
  } else {
    // Only comparable effort levels can be stepped down. Leave inheritance to the runtime.
    const rank = ORDERED_EFFORTS.indexOf(previous);
    if (rank > 0)
      thinkingLevel =
        ORDERED_EFFORTS.slice(0, rank).findLast((option) => options.includes(option)) ?? null;
  }
  return { thinkingLevel, serviceTier: null };
}

module.exports = {
  conversationThinkingDefault,
  modelCapabilities,
  settingsForModelSwitch,
  validModelCapabilities,
  validModelSettings,
  validModelSettingsPatch,
};
