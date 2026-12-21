// Desktop-notification helpers shared by the app-level <Notifier/>.
//
// Pure classifiers + a single fireNotification() that routes to either:
//  - the Electron main process (native macOS Notification, authoritative gating
//    on config + foreground Chat), via window.openclawDesktop.notify; or
//  - the Web Notification API fallback in the dev harness (manage-serve, no
//    Electron), which checks the active route and document focus here.
//
// Kept framework-free (no React) so the logic is testable in isolation.

export type NotifyCategory = "chat" | "cron" | "task" | "proactive";

export type TaskNotificationTarget = {
  kind: "task";
  backendId: string;
  taskId: string;
  boardId?: string;
  sessionKey?: string;
};
export type NotifyTarget =
  | string
  | TaskNotificationTarget
  | { kind: "cron"; backendId: string; jobId: string }
  | { kind: "chat"; backendId: string; agentId: string; sessionKey: string };

export interface NotifyPayload {
  category: NotifyCategory;
  lastRunAt?: number;
  title: string;
  body: string;
  // Strings retain existing chat / inspiration and legacy cron click targets.
  target?: NotifyTarget | null;
}

export interface OpenTargetPayload {
  category: NotifyCategory;
  target: NotifyTarget | null;
}

interface OpenclawDesktop {
  notify?: (p: NotifyPayload) => Promise<boolean> | boolean;
  onOpenTarget?: (cb: (p: OpenTargetPayload) => void) => () => void;
}
function desktop(): OpenclawDesktop | undefined {
  return (window as unknown as { openclawDesktop?: OpenclawDesktop }).openclawDesktop;
}
export function isElectron(): boolean {
  return !!desktop()?.notify;
}

export function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
export function agentOf(key: string): string {
  const segs = String(key || "").split(":");
  return segs[1] || segs[0] || key;
}

// Tail kind after `agent:<id>:` — decides which sessions count as "chat" (i.e.
// something I drove from the UI) vs channel/cron/internal (handled elsewhere or
// not "me"). Mirrors the conventions used in ChatPage.
export function sessionTailKind(key: string): "chat" | "cron" | "channel" | "internal" {
  const tail = String(key || "")
    .split(":")
    .slice(2)
    .join(":");
  if (/^cron/i.test(tail)) return "cron";
  if (/^(sub-?agent|dream|dashboard:inspiration-)/i.test(tail)) return "internal";
  if (/^telegram/i.test(tail)) return "channel";
  return "chat"; // main, dashboard:*, or any other UI-driven session
}

const HEARTBEAT = /^(HEARTBEAT_OK|NO_REPLY)\b/;

// Join an assistant message's visible text blocks (skip thinking/toolCall);
// "" when nothing renderable.
export function extractAssistantText(message: unknown): string {
  const m = message as { role?: string; content?: unknown } | null;
  if (!m || m.role !== "assistant") return "";
  let text = "";
  if (Array.isArray(m.content)) {
    for (const c of m.content as Array<{ type?: string; text?: string }>) {
      if (c && c.type !== "thinking" && c.type !== "toolCall" && typeof c.text === "string")
        text += c.text;
    }
  } else if (typeof m.content === "string") {
    text = m.content;
  }
  return text.trim();
}

export function snippet(s: string, max = 120): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

// Build a chat notification from a final assistant message, or null when it is
// NOT notify-worthy: not a UI-driven session, an error/empty turn, or a
// heartbeat ack. Cron and Inspiration are polled separately; channels have
// their own apps.
export function chatNotificationFor(message: unknown, sessionKey: string): NotifyPayload | null {
  if (message && typeof message === "object" && "shoggoth" in message) {
    const meta = message.shoggoth as {
      source?: string;
      notificationCategory?: string;
      proactiveNotice?: unknown;
    } | null;
    const source = meta?.source;
    if (
      source === "cron" ||
      source === "inspiration" ||
      source === "proactive" ||
      source === "watch" ||
      meta?.notificationCategory === "proactive" ||
      meta?.proactiveNotice
    )
      return null;
  }
  if (sessionTailKind(sessionKey) !== "chat") return null;
  const m = message as { stopReason?: string; isError?: boolean } | null;
  if (m?.stopReason === "error" || m?.isError) return null;
  const text = extractAssistantText(message);
  if (!text || HEARTBEAT.test(text)) return null;
  return {
    category: "chat",
    title: cap(agentOf(sessionKey)) || "OpenClaw",
    body: snippet(text),
    target: sessionKey,
  };
}

// Fire a notification through the best available channel. In Electron the main
// process re-gates authoritatively (config toggle + foreground Chat); the optional
// onClick is only used by the Web fallback (Electron routes clicks via IPC).
export async function fireNotification(
  p: NotifyPayload,
  opts?: { onClick?: () => void },
): Promise<boolean> {
  const d = desktop();
  if (d?.notify) {
    try {
      return Boolean(await d.notify(p));
    } catch {
      return false;
    }
  }
  // Dev / web fallback.
  if (typeof Notification === "undefined") return false;
  const inChat = () => {
    const route = window.location.hash.slice(1).split(/[?#]/, 1)[0] || "/";
    return (
      (route === "/" || /^\/chat\/*$/i.test(route)) &&
      typeof document !== "undefined" &&
      !document.hidden &&
      document.hasFocus()
    );
  };
  if (inChat()) return false;
  const show = (): boolean => {
    try {
      const n = new Notification(p.title, { body: p.body });
      if (opts?.onClick) {
        n.onclick = () => {
          try {
            window.focus();
          } catch {
            /* ignore */
          }
          opts.onClick?.();
        };
      }
      return true;
    } catch {
      return false;
    }
  };
  if (Notification.permission === "granted") return show();
  if (Notification.permission === "denied") return false;
  try {
    const permission = await Notification.requestPermission();
    return permission === "granted" && !inChat() ? show() : false;
  } catch {
    return false;
  }
}

// Subscribe to notification click-throughs from the Electron main process.
// No-op (returns an empty unsubscribe) outside Electron.
export function onOpenTarget(cb: (p: OpenTargetPayload) => void): () => void {
  const d = desktop();
  if (d?.onOpenTarget) return d.onOpenTarget(cb);
  return () => {};
}
