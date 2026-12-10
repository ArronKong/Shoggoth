"use strict";
const { literalText } = require("./condition-watch-protocol");
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function scalarAt(data, field) {
  let value = data;
  for (const key of field.split(".")) {
    if ((!isRecord(value) && !Array.isArray(value)) || !Object.hasOwn(value, key)) return null;
    value = value[key];
  }
  return ["boolean", "number", "string"].includes(typeof value) ? String(value) : null;
}

function eventEvidence({ source, predicate }, data, provider) {
  if (predicate.field) {
    const value = scalarAt(data, predicate.field);
    if (
      predicate.equals !== undefined
        ? value !== predicate.equals
        : !value?.includes(predicate.contains)
    )
      return null;
  }
  const defaults = {
    github: [
      "action",
      "repository.full_name",
      "pull_request.title",
      "issue.title",
      "ref",
      "head_commit.message",
      "release.name",
      "sender.login",
    ],
    "agently-mail": ["message.subject", "message.from.email", "message.message_id"],
    "outlook-mail": ["changeType", "resourceData.subject", "resourceData.id", "resource"],
    "outlook-calendar": ["changeType", "resourceData.subject", "resourceData.id", "resource"],
    "home-assistant": ["entity_id", "new_state.state", "old_state.state"],
    mijia: ["entity_id", "new_state.state", "old_state.state"],
  };
  const fallback = [
    "subject",
    "sender",
    "snippet",
    "message_text",
    "title",
    "message",
    "author",
    "text",
    "name",
  ];
  // Composio PR events use the generic summary. Keep the action that confirms a newly opened PR.
  if (source.kind === "composio_trigger" && source.slug === "GITHUB_PULL_REQUEST_EVENT")
    fallback.unshift("action");
  const selected = source.select ?? defaults[provider] ?? fallback;
  const summary = [];
  for (const field of selected) {
    const raw = scalarAt(data, field);
    if (raw) summary.push({ field, value: literalText(raw.slice(0, 2048), 240) });
    if (summary.length === 6) break;
  }
  return { summary };
}

module.exports = { eventEvidence };
