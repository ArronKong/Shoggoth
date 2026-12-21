import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useTranslation } from "react-i18next";
import { NAV_ICON_COMPONENTS } from "./NavIcons";
import {
  formatShortcut,
  setCommandPaletteOpenState,
  useChatPaletteSnapshot,
  type AppCommand,
  type ChatCommand,
  type PaletteChatItem,
} from "../lib/appCommands";
import styles from "./CommandPalette.module.css";

export interface PaletteNavEntry {
  to: string;
  labelKey: string;
  iconSrc: string;
  shortcutKey: string;
}

export interface CommandPaletteItem {
  id: string;
  section: "actions" | "recent" | "navigation";
  title: string;
  subtitle?: string;
  keywords?: string;
  shortcut?: string;
  meta?: string;
  icon: ReactNode;
  onSelect: () => void;
}

function IconSearch() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="9" cy="9" r="5.75" stroke="currentColor" strokeWidth="1.6" />
      <path d="M13.5 13.5L17 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function IconNewAssistant() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M4.5 4.75h11A1.75 1.75 0 0 1 17.25 6.5v7A1.75 1.75 0 0 1 15.5 15.25H8.5L5 17.75v-2.5h-.5A1.75 1.75 0 0 1 2.75 13.5v-7A1.75 1.75 0 0 1 4.5 4.75Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M10 7.75v4.5M7.75 10h4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function IconCreateGroup() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="7.5" cy="7.5" r="2.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M3.25 15.25c.5-2.1 2.2-3.25 4.25-3.25s3.75 1.15 4.25 3.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M14.5 7.5v4.5M12.25 9.75h4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function IconChat() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M4.5 4.75h11A1.75 1.75 0 0 1 17.25 6.5v7A1.75 1.75 0 0 1 15.5 15.25H8.5L5 17.75v-2.5h-.5A1.75 1.75 0 0 1 2.75 13.5v-7A1.75 1.75 0 0 1 4.5 4.75Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconGroup() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="7.5" cy="7.5" r="2.35" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="13" cy="8.25" r="1.9" stroke="currentColor" strokeWidth="1.4" />
      <path d="M3.25 15.25c.5-2 2.1-3.1 4.25-3.1s3.75 1.1 4.25 3.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M12.5 12.4c1.65.15 3 1.05 3.5 2.85" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function formatPaletteRelativeTime(ts: number, justNow: string, updatedPrefix: string): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const delta = Math.max(0, Date.now() - ts);
  if (delta < 60_000) return justNow;
  const mins = Math.floor(delta / 60_000);
  if (mins < 60) return updatedPrefix.replace("{{time}}", `${mins}m`);
  const hours = Math.floor(mins / 60);
  if (hours < 24) return updatedPrefix.replace("{{time}}", `${hours}h`);
  const days = Math.floor(hours / 24);
  if (days < 30) return updatedPrefix.replace("{{time}}", `${days}d`);
  return new Date(ts).toLocaleDateString();
}

export function filterPaletteItems<T extends { title: string; subtitle?: string; keywords?: string }>(
  items: readonly T[],
  rawQuery: string,
): T[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...items];
  const tokens = query.split(/\s+/u).filter(Boolean);
  return items.filter((item) => {
    const haystack = `${item.title} ${item.subtitle ?? ""} ${item.keywords ?? ""}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export default function CommandPalette({
  open,
  onClose,
  navEntries,
  onExecuteCommand,
  onExecuteChatCommand,
}: {
  open: boolean;
  onClose: () => void;
  navEntries: readonly PaletteNavEntry[];
  onExecuteCommand: (command: AppCommand) => void;
  onExecuteChatCommand: (command: ChatCommand) => void;
}) {
  const { t } = useTranslation();
  const snapshot = useChatPaletteSnapshot();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setCommandPaletteOpenState(open);
    if (open) {
      const activeEl = document.activeElement;
      previousFocusRef.current = activeEl instanceof HTMLElement ? activeEl : null;
      setQuery("");
      setActiveIndex(0);
      const raf = window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
    return undefined;
  }, [open]);

  useEffect(() => () => {
    setCommandPaletteOpenState(false);
  }, []);

  const closeAndRestoreFocus = () => {
    onClose();
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected) {
      window.requestAnimationFrame(() => {
        if (document.activeElement === document.body || !document.activeElement) {
          prev.focus({ preventScroll: true });
        }
      });
    }
  };

  const allItems = useMemo<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [];

    if (snapshot.canCreateAgent) {
      items.push({
        id: "action:new-assistant",
        section: "actions",
        title: t("chat.newAssistant"),
        keywords: "new assistant create agent chat",
        shortcut: formatShortcut("N"),
        icon: <IconNewAssistant />,
        onSelect: () => {
          onClose();
          onExecuteCommand({ type: "new-assistant" });
        },
      });
    }

    items.push({
      id: "action:search-chats",
      section: "actions",
      title: t("chat.globalSearchTitle"),
      keywords: "search chats messages history find",
      shortcut: formatShortcut("F"),
      icon: <IconSearch />,
      onSelect: () => {
        onClose();
        onExecuteCommand({ type: "search-chats" });
      },
    });

    if (snapshot.groupChatEnabled) {
      items.push({
        id: "action:create-group",
        section: "actions",
        title: t("groupChat.createTitle"),
        keywords: "create group chat multi agent",
        shortcut: formatShortcut("N", { shift: true }),
        icon: <IconCreateGroup />,
        onSelect: () => {
          onClose();
          onExecuteCommand({ type: "create-group" });
        },
      });
    }

    const recentLimit = query.trim() ? 12 : 5;
    const recentChats: PaletteChatItem[] = snapshot.items.slice(0, recentLimit);
    const justNow = t("chat.justNow");
    const updatedTpl = t("commandPalette.updatedAgo");

    for (const chat of recentChats) {
      if (chat.kind === "group") {
        items.push({
          id: `recent:${chat.id}`,
          section: "recent",
          title: chat.title,
          subtitle: chat.subtitle,
          keywords: `group ${chat.groupId}`,
          meta: formatPaletteRelativeTime(chat.time, justNow, updatedTpl),
          icon: <IconGroup />,
          onSelect: () => {
            onClose();
            onExecuteChatCommand({ type: "open-group", groupId: chat.groupId });
          },
        });
      } else {
        items.push({
          id: `recent:${chat.id}`,
          section: "recent",
          title: chat.title,
          subtitle: chat.subtitle,
          keywords: `chat assistant agent ${chat.agentId}`,
          meta: formatPaletteRelativeTime(chat.time, justNow, updatedTpl),
          icon: <IconChat />,
          onSelect: () => {
            onClose();
            onExecuteChatCommand({
              type: "open-chat",
              sessionKey: chat.sessionKey,
              agentId: chat.agentId,
            });
          },
        });
      }
    }

    for (const entry of navEntries) {
      const label = t(entry.labelKey);
      const InlineIcon = entry.to === "/inspirations" ? undefined : NAV_ICON_COMPONENTS[entry.to];
      items.push({
        id: `nav:${entry.to}`,
        section: "navigation",
        title: label,
        keywords: `${entry.to.replace(/^\//, "")} view page navigation`,
        shortcut: formatShortcut(entry.shortcutKey),
        icon: InlineIcon ? (
          <InlineIcon className={styles.navIconSvg} />
        ) : (
          <img
            className={entry.to === "/inspirations" ? styles.navIconPlainImg : styles.navIconImg}
            src={entry.iconSrc}
            alt=""
            aria-hidden="true"
          />
        ),
        onSelect: () => {
          onClose();
          onExecuteCommand({ type: "navigate", path: entry.to });
        },
      });
    }

    return items;
  }, [navEntries, onClose, onExecuteChatCommand, onExecuteCommand, query, snapshot, t]);

  const filteredItems = useMemo(() => filterPaletteItems(allItems, query), [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeIndex >= filteredItems.length && filteredItems.length > 0) {
      setActiveIndex(filteredItems.length - 1);
    }
  }, [activeIndex, filteredItems.length]);

  useEffect(() => {
    if (!open) return;
    const node = itemRefs.current[activeIndex];
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const sections = useMemo(() => {
    const order: Array<{ key: CommandPaletteItem["section"]; label: string }> = [
      { key: "actions", label: t("commandPalette.sections.quickActions") },
      { key: "recent", label: t("commandPalette.sections.recentChats") },
      { key: "navigation", label: t("commandPalette.sections.navigation") },
    ];
    let runningIndex = 0;
    return order
      .map((sec) => {
        const entries = filteredItems
          .filter((item) => item.section === sec.key)
          .map((item) => ({ item, index: runningIndex++ }));
        return { ...sec, entries };
      })
      .filter((sec) => sec.entries.length > 0);
  }, [filteredItems, t]);

  const flatOrder = useMemo(
    () => sections.flatMap((sec) => sec.entries.map((e) => e.item)),
    [sections],
  );

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (flatOrder.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatOrder.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (flatOrder.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatOrder.length) % flatOrder.length);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = flatOrder[activeIndex];
      if (target) target.onSelect();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAndRestoreFocus();
    }
  };

  const activeItem = flatOrder[activeIndex];

  return (
    <Dialog.Root
      open={open}
      modal={true}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeAndRestoreFocus();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={styles.backdrop} />
        <Dialog.Popup
          className={styles.popup}
          initialFocus={inputRef}
          data-command-palette="true"
          data-testid="command-palette"
        >
          <Dialog.Title className={styles.srOnly}>{t("commandPalette.title")}</Dialog.Title>
          <div className={styles.searchBar}>
            <span className={styles.searchIcon} aria-hidden="true">
              <IconSearch />
            </span>
            <input
              ref={inputRef}
              type="text"
              className={styles.input}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onInputKeyDown}
              placeholder={t("commandPalette.placeholder")}
              aria-label={t("commandPalette.placeholder")}
              aria-autocomplete="list"
              aria-controls="command-palette-listbox"
              aria-activedescendant={activeItem ? `cmd-item-${activeItem.id}` : undefined}
              role="combobox"
              aria-expanded={true}
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              className={styles.escButton}
              onClick={closeAndRestoreFocus}
              aria-label={t("common.close")}
            >
              Esc
            </button>
          </div>

          <div
            id="command-palette-listbox"
            className={styles.list}
            role="listbox"
            aria-label={t("commandPalette.title")}
          >
            {sections.length === 0 ? (
              <div className={styles.empty}>{t("commandPalette.empty")}</div>
            ) : (
              sections.map((section) => (
                <div key={section.key} className={styles.group} role="group" aria-label={section.label}>
                  <div className={styles.groupLabel}>{section.label}</div>
                  {section.entries.map(({ item, index }) => {
                    const isActive = index === activeIndex;
                    return (
                      <button
                        key={item.id}
                        id={`cmd-item-${item.id}`}
                        ref={(el) => {
                          itemRefs.current[index] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={isActive ? `${styles.item} ${styles.itemActive}` : styles.item}
                        onMouseMove={() => {
                          if (activeIndex !== index) setActiveIndex(index);
                        }}
                        onClick={() => item.onSelect()}
                      >
                        <span className={styles.itemMain}>
                          <span className={styles.itemIcon} aria-hidden="true">
                            {item.icon}
                          </span>
                          <span className={styles.itemText}>
                            <span className={styles.itemTitle}>{item.title}</span>
                            {item.subtitle ? (
                              <span className={styles.itemSubtitle}>{item.subtitle}</span>
                            ) : null}
                          </span>
                        </span>
                        {item.shortcut ? (
                          <kbd className={styles.kbd}>{item.shortcut}</kbd>
                        ) : item.meta ? (
                          <span className={styles.itemMeta}>{item.meta}</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className={styles.footer} aria-hidden="true">
            <span className={styles.footerHint}>
              <kbd className={styles.footerKbd}>↑↓</kbd>
              <span>{t("commandPalette.footer.navigate")}</span>
            </span>
            <span className={styles.footerHint}>
              <kbd className={styles.footerKbd}>↵</kbd>
              <span>{t("commandPalette.footer.open")}</span>
            </span>
            <span className={styles.footerHint}>
              <kbd className={styles.footerKbd}>Esc</kbd>
              <span>{t("commandPalette.footer.close")}</span>
            </span>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
