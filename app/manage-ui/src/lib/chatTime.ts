let formatter: Intl.DateTimeFormat | undefined;
let systemFormat = "";
const labels = new Map<number, string>();

/** Message footers use the system locale and local time, including month/day. */
export function formatChatTime(ts?: number): string {
  if (!ts) return "";
  // A render can format hundreds of footers. Resolve the system preferences
  // once for this batch, then observe locale or time-zone changes on the next.
  if (!formatter) {
    formatter = new Intl.DateTimeFormat([], {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    const settings = JSON.stringify(formatter.resolvedOptions());
    if (settings !== systemFormat) {
      labels.clear();
      systemFormat = settings;
    }
    queueMicrotask(() => {
      formatter = undefined;
    });
  }
  const cached = labels.get(ts);
  if (cached !== undefined) return cached;
  const date = new Date(ts);
  const label = Number.isNaN(date.getTime()) ? date.toString() : formatter.format(date);
  if (labels.size >= 1024) labels.clear();
  labels.set(ts, label);
  return label;
}
