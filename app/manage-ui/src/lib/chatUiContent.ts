export interface NativePageArtifactPart {
  type: "page_artifact";
  schemaVersion: 1;
  pageId: string;
  revision: number;
  sourceEventId: string;
  segmentId: string;
  title: string;
  summary: string;
  width: "column" | "wide" | "full";
  lang: string;
}

const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const pageIdRe = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const pageWidths = new Set(["column", "wide", "full"]);

export function isPageId(value: unknown): value is string {
  return typeof value === "string" && pageIdRe.test(value);
}

export function normalizeNativePagePart(raw: unknown): NativePageArtifactPart | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const keys = [
    "type",
    "schemaVersion",
    "pageId",
    "revision",
    "sourceEventId",
    "segmentId",
    "title",
    "summary",
    "width",
    "lang",
  ];
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key)) ||
    value.type !== "page_artifact" ||
    value.schemaVersion !== 1 ||
    !Number.isSafeInteger(value.revision) ||
    (value.revision as number) < 1 ||
    !isPageId(value.pageId) ||
    ["sourceEventId", "segmentId"].some(
      (key) => typeof value[key] !== "string" || !id.test(value[key] as string),
    ) ||
    typeof value.title !== "string" ||
    !value.title.trim() ||
    value.title.length > 160 ||
    typeof value.summary !== "string" ||
    value.summary.length > 600 ||
    typeof value.width !== "string" ||
    !pageWidths.has(value.width) ||
    typeof value.lang !== "string" ||
    !value.lang.trim() ||
    value.lang.length > 32 ||
    [value.title, value.summary, value.lang].some(
      (text) =>
        new TextDecoder().decode(new TextEncoder().encode(text)) !== text ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text),
    )
  )
    return null;
  if (new TextEncoder().encode(JSON.stringify(value)).length > 8192) return null;
  return value as unknown as NativePageArtifactPart;
}

export function legacyUiFallbackText(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.type !== "ui_artifact") return null;
  const title =
    typeof value.title === "string" && value.title.trim() ? value.title.trim() : "交互卡片";
  const summary = typeof value.summary === "string" ? value.summary.trim() : "";
  return summary ? `[交互卡片：${title}] ${summary}` : `[交互卡片：${title}]`;
}

export function nativePageSummary(part: NativePageArtifactPart): string {
  return part.summary ? `[页面：${part.title}] ${part.summary}` : `[页面：${part.title}]`;
}

const canonicalId = (value: unknown): string | undefined =>
  typeof value === "string" && id.test(value) ? value : undefined;

// Display grouping keeps each assistant text's canonical source alongside
// Shoggoth Page artifacts emitted in the same native run.
export function groupNativeUiHistory(raw: any[]): any[] {
  let pageRuns: Set<string> | null = null;
  for (const message of raw) {
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    const runId = message.shoggoth?.runId;
    if (!runId) continue;
    for (const part of message.content) {
      if (
        (part as { type?: unknown } | null)?.type === "page_artifact" &&
        normalizeNativePagePart(part)
      ) {
        if (!pageRuns) pageRuns = new Set<string>();
        pageRuns.add(runId);
        break;
      }
    }
  }
  if (!pageRuns) return raw;
  const output: any[] = [];
  for (const message of raw) {
    const runId = message?.shoggoth?.runId;
    // A question needs its own event ID for a later, non-adjacent answer.
    const eligible =
      pageRuns.has(runId) &&
      !message.shoggoth?.promptRequestId &&
      ["assistant", "toolResult"].includes(message.role);
    if (!eligible) {
      output.push(message);
      continue;
    }
    const sourceEventId =
      message.role === "assistant" ? canonicalId(message.shoggoth?.sourceEventId) : undefined;
    const content = message.content.map((part: any) =>
      part?.type === "text" ? { ...part, sourceEventId } : part,
    );
    const allowedSource =
      sourceEventId && message.shoggoth?.contextExcluded !== true ? sourceEventId : undefined;
    const previous = output.at(-1);
    if (previous?.shoggoth?.uiDisplayRunId === runId) {
      previous.content.push(...content);
      previous.timestamp = message.timestamp;
      if (allowedSource && !previous.shoggoth.sourceEventIds.includes(allowedSource))
        previous.shoggoth.sourceEventIds.push(allowedSource);
    } else
      output.push({
        ...message,
        role: "assistant",
        content,
        shoggoth: {
          ...message.shoggoth,
          uiDisplayRunId: runId,
          displayId: `native-run:${runId}`,
          sourceEventIds: allowedSource ? [allowedSource] : [],
        },
      });
  }
  return output;
}
