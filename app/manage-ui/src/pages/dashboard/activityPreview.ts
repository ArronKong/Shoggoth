import { legacyWatchHeader } from "../../lib/groupReply";
import { md } from "../../lib/markdown";
import type { DashboardActivityEntry } from "../../types";

function inlineText(body: string): string {
  return md
    .parse(body, {})
    .filter((token) => token.type === "inline")
    .map((token) =>
      (token.children ?? [])
        .map((part) => (part.type.endsWith("break") ? " " : part.content))
        .join(""),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export default function activityPreview(entry: DashboardActivityEntry): string {
  const text = entry.summary || "";
  if (entry.kind === "condition_watch") return inlineText(text.replace(legacyWatchHeader, ""));
  // A report can start with a file link whose URL alone would fill both lines.
  if (entry.kind === "cron" && entry.severity === "success" && text.includes("](")) {
    const preview = inlineText(text);
    if (preview) return preview;
  }
  return text
    .replace(/[*_`#]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
