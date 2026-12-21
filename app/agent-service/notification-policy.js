"use strict";
const { inActiveHours, validTimezone } = require("./proactive-service-protocol");
const CATEGORIES = new Set(["chat", "cron", "task", "proactive", "spend"]);
const SOURCE_CATEGORIES = new Map([
  ["condition_watch", "proactive"], ["heartbeat", "proactive"], ["cron", "cron"], ["background_task", "task"],
]);

// Follow-up trials use the shared policy. An explicit subset (including
// the empty string for shadow-only comparisons) always wins over the stage.
function coordinationSources(sources, stage, environmentStage) {
  if (stage == null && ["A", "B"].includes(environmentStage)) stage = environmentStage;
  return sources ?? (["A", "B", "C"].includes(stage) ? Array.from(SOURCE_CATEGORIES.keys()).join(",") : "");
}

// Roll out only explicitly named Service producers. The renderer cannot opt a
// source in by adding fields to its openclaw:notify payload.
function notificationRollout(sources = "") {
  const enabled = new Set(typeof sources === "string" ? sources.split(",").map(value => value.trim()) : []);
  return (source, category) => {
    if (!SOURCE_CATEGORIES.has(source) || SOURCE_CATEGORIES.get(source) !== category) return null;
    return enabled.has(source) ? "enabled" : "shadow";
  };
}
function notificationPolicy({ config, category, focused = false, now = Date.now() }) {
  if (!CATEGORIES.has(category)) return { allowed: false, reason: "invalid_category" };
  const enabled = category === "spend"
    ? config?.notifications?.spend !== false
    : config?.notifications?.[category] === true;
  if (!enabled) return { allowed: false, reason: "notifications_disabled" };
  if (focused && config?.notificationPolicy?.suppressWhileFocused !== false) return { allowed: false, reason: "foreground" };
  const quiet = config?.notificationPolicy?.quietHours;
  if (quiet && validTimezone(quiet.timezone) && inActiveHours(now, quiet.timezone, quiet)) {
    return { allowed: false, reason: "quiet_hours" };
  }
  return { allowed: true, reason: null };
}
module.exports = { notificationPolicy, notificationRollout, coordinationSources, CATEGORIES };
