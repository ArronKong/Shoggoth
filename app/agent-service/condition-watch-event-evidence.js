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
  // Native Gmail events may already contain a preview of the body. Keep
  // that out of predicates, history and prompts for metadata-only watches.
  if (source.mail?.readBody === false && source.kind === "connector_event") {
    if (provider === "agently-mail") {
      const { subject, from, message_id, created_at } = data.message ?? {};
      data = { message: { subject, from: { email: from?.email }, message_id, created_at } };
    } else {
      const { id, threadId, subject, sender, date } = data;
      data = { id, threadId, subject, sender, date };
    }
  }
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
  // Keep the event's own web page so the delivered notice can link its source.
  // API URLs serve JSON, so only browser pages qualify.
  if (!summary.some((item) => /(?:^|[._])(?:url|link|href)$/iu.test(item.field))) {
    for (const field of [
      "html_url",
      "url",
      "pull_request.html_url",
      "issue.html_url",
      "release.html_url",
      "head_commit.url",
    ]) {
      const raw = scalarAt(data, field);
      if (
        raw &&
        /^https:\/\//iu.test(raw) &&
        !/^https:\/\/api\./iu.test(raw) &&
        raw.length <= 2048
      ) {
        summary.push({ field, value: literalText(raw, 2048) });
        break;
      }
    }
  }
  return { summary };
}

module.exports = { eventEvidence };
