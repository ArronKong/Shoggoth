import { useSyncExternalStore } from "react";

export type AppCommand =
  | { type: "toggle-command-palette" }
  | { type: "new-assistant" }
  | { type: "create-group" }
  | { type: "search-chats" }
  | { type: "navigate"; path: string };

export type ChatCommand =
  | { type: "search-chats" }
  | { type: "new-assistant" }
  | { type: "create-group" }
  | { type: "open-chat"; sessionKey: string; agentId?: string }
  | { type: "open-group"; groupId: string };

export type PaletteChatItem =
  | {
      kind: "agent";
      id: string;
      title: string;
      subtitle?: string;
      time: number;
      sessionKey: string;
      agentId: string;
    }
  | {
      kind: "group";
      id: string;
      title: string;
      subtitle?: string;
      time: number;
      groupId: string;
    };

export interface ChatPaletteSnapshot {
  items: PaletteChatItem[];
  canCreateAgent: boolean;
  groupChatEnabled: boolean;
}

export function isMacPlatform(nav?: Pick<Navigator, "platform" | "userAgent">): boolean {
  const source = nav ?? (typeof navigator !== "undefined" ? navigator : undefined);
  if (!source) return false;
  const platform = source.platform || "";
  const ua = source.userAgent || "";
  return /mac/i.test(platform) || /mac os x|macintosh/i.test(ua);
}

export function formatShortcut(
  key: string,
  options?: { shift?: boolean; isMac?: boolean },
): string {
  const mac = options?.isMac ?? isMacPlatform();
  const displayKey = key.length === 1 ? key.toUpperCase() : key;
  if (mac) {
    return `${options?.shift ? "⇧" : ""}⌘${displayKey}`;
  }
  return `Ctrl+${options?.shift ? "Shift+" : ""}${displayKey}`;
}

export function formatAriaKeyShortcut(
  key: string,
  options?: { shift?: boolean; isMac?: boolean },
): string {
  const mac = options?.isMac ?? isMacPlatform();
  const mod = mac ? "Meta" : "Control";
  const displayKey = key.length === 1 ? key.toUpperCase() : key;
  return `${mod}+${options?.shift ? "Shift+" : ""}${displayKey}`;
}

export interface ShortcutKeyEvent {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export function matchAppShortcut(
  e: ShortcutKeyEvent,
  primaryRoutes: readonly string[],
  isMac = isMacPlatform(),
): AppCommand | null {
  if (e.isComposing || e.keyCode === 229) return null;
  if (e.altKey) return null;
  const hasPrimary = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!hasPrimary) return null;

  const lower = e.key.toLowerCase();
  if (!e.shiftKey) {
    if (lower === "k") return { type: "toggle-command-palette" };
    if (lower === "n") return { type: "new-assistant" };
    if (lower === "f") return { type: "search-chats" };
    if (e.key === ",") return { type: "navigate", path: "/settings" };
    if (e.key >= "1" && e.key <= "9") {
      const idx = Number(e.key) - 1;
      const path = primaryRoutes[idx];
      if (path) return { type: "navigate", path };
    }
    return null;
  }

  if (lower === "n") return { type: "create-group" };
  return null;
}

export function parseAppCommand(raw: unknown): AppCommand | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  switch (obj.type) {
    case "toggle-command-palette":
    case "new-assistant":
    case "create-group":
    case "search-chats":
      return { type: obj.type };
    case "navigate":
      if (typeof obj.path === "string" && obj.path.startsWith("/")) {
        return { type: "navigate", path: obj.path };
      }
      return null;
    default:
      return null;
  }
}

// --- Chat command dispatch bridge (App -> kept-alive ChatPage) ---

type ChatCommandHandler = (command: ChatCommand) => void;
let activeChatHandler: ChatCommandHandler | null = null;
let pendingChatCommand: ChatCommand | null = null;

export function dispatchChatCommand(command: ChatCommand): void {
  if (activeChatHandler) {
    activeChatHandler(command);
  } else {
    pendingChatCommand = command;
  }
}

export function clearPendingChatCommand(): void {
  pendingChatCommand = null;
}

export function registerChatCommandHandler(handler: ChatCommandHandler): () => void {
  activeChatHandler = handler;
  if (pendingChatCommand) {
    const queued = pendingChatCommand;
    pendingChatCommand = null;
    handler(queued);
  }
  return () => {
    if (activeChatHandler === handler) {
      activeChatHandler = null;
    }
  };
}

// --- Recent chats snapshot store (ChatPage -> CommandPalette) ---

const EMPTY_SNAPSHOT: ChatPaletteSnapshot = {
  items: [],
  canCreateAgent: true,
  groupChatEnabled: true,
};

let currentSnapshot: ChatPaletteSnapshot = EMPTY_SNAPSHOT;
const snapshotListeners = new Set<() => void>();

export function publishChatPaletteSnapshot(snapshot: ChatPaletteSnapshot): void {
  currentSnapshot = snapshot;
  for (const listener of snapshotListeners) listener();
}

export function getChatPaletteSnapshot(): ChatPaletteSnapshot {
  return currentSnapshot;
}

function subscribeChatPaletteSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

export function useChatPaletteSnapshot(): ChatPaletteSnapshot {
  return useSyncExternalStore(
    subscribeChatPaletteSnapshot,
    getChatPaletteSnapshot,
    getChatPaletteSnapshot,
  );
}

// --- Synchronous open-state guard for ChatPage onTypeAnywhere ---

let commandPaletteOpen = false;

export function setCommandPaletteOpenState(open: boolean): void {
  commandPaletteOpen = open;
}

export function isCommandPaletteOpen(): boolean {
  return commandPaletteOpen;
}
