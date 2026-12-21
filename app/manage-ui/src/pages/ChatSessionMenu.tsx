import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import FilterTabs from "../components/FilterTabs";
import type { CodexDesktopWriterState } from "../lib/codexDesktopWriter";
import { SESSION_CATEGORY_ORDER, isVisibleSession, sessionCategoryOf, type SessionCategory, type SessionCategoryRow } from "../lib/sessionKind";
import type { ChatExportFormat } from "../lib/chatExport";
import { IconDownload, IconPlus, IconSearch } from "./chatIcons";
import "./ChatModelMenu.css";

export interface SessionMenuRow extends SessionCategoryRow {
  codexDesktopWriter?: CodexDesktopWriterState;
  /** 已算好的显示名（friendlySessionLabel）。 */
  title: string;
  /** 最近消息仅参与搜索，不在单行列表中显示。 */
  sub: string;
  /** 已格式化的相对时间（"3m" / "2026/7/20"），空串 = 不显示。 */
  time: string;
  unread?: boolean;
}

// 会话切换器：头部包含搜索框和会话类型筛选，列表沿用 ChatPage 排好的顺序。
//
// 可见性由 isVisibleSession 统一决定；子代理过程归父对话，底层会话记录保留。
//
// 与模型菜单共用搜索、筛选和列表样式。会话菜单从聊天顶部向下展开。
export default function ChatSessionMenu({
  sessions: allSessions,
  activeKey,
  mainSessionKey,
  onSelect,
  onCreate,
  canExport = false,
  onExport,
}: {
  sessions: SessionMenuRow[];
  activeKey: string;
  mainSessionKey?: string;
  onSelect: (key: string) => void;
  onCreate: () => void;
  canExport?: boolean;
  onExport?: (format: ChatExportFormat) => void;
}) {
  const sessions = useMemo(() => allSessions.filter(isVisibleSession), [allSessions]);
  const { t } = useTranslation();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [query, setQuery] = useState("");
  // null = 全部；否则只显示该类型。与搜索框叠加生效。
  const [kindFilter, setKindFilter] = useState<SessionCategory | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [popupStyle, setPopupStyle] = useState<CSSProperties>();

  // 头部在窄窗口会换到第二行，按实际锚点约束浮层，四边留白不会被视口裁掉。
  useLayoutEffect(() => {
    if (!open) return;
    const position = (event?: Event) => {
      if (event?.target instanceof Node && rootRef.current?.contains(event.target)) return;
      const rect = rootRef.current?.getBoundingClientRect();
      const popup = popupRef.current;
      if (!rect || !popup) return;
      const width = popup.getBoundingClientRect().width;
      const left = Math.max(32, Math.min(rect.left, window.innerWidth - width - 32));
      setPopupStyle({ left: left - rect.left, maxHeight: Math.max(0, window.innerHeight - rect.bottom - 40) });
    };
    position();
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [open]);

  // 关闭时清空筛选；打开后接管外部点击与 Escape（与模型菜单同一套收尾）。
  useEffect(() => {
    if (!open) {
      setQuery("");
      setKindFilter(null);
      setExportOpen(false);
      return;
    }
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // 有主会话时从列表顶部打开。其他列表打开时将当前会话滚到列表中间。
  useEffect(() => {
    if (!open || mainSessionKey) return;
    const raf = requestAnimationFrame(() => {
      const list = listRef.current;
      const item = list?.querySelector<HTMLElement>(".model-menu__item.is-active");
      if (list && item) {
        const delta = item.getBoundingClientRect().top - list.getBoundingClientRect().top;
        list.scrollTop += delta - (list.clientHeight - item.clientHeight) / 2;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open, mainSessionKey, sessions.length]);

  const active = sessions.find((s) => s.key === activeKey);
  const kindOf = useMemo(() => {
    const m = new Map<string, SessionCategory>();
    for (const s of sessions) m.set(s.key, sessionCategoryOf(s));
    return m;
  }, [sessions]);

  // Tab 行只列**真实存在**的类型（自动分 Tab），顺序固定，各带条数。不随搜索词
  // 变化，避免打字时 Tab 抖动。
  const kinds = useMemo(() => {
    const count = new Map<SessionCategory, number>();
    for (const s of sessions) {
      const k = kindOf.get(s.key) ?? "other";
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    return SESSION_CATEGORY_ORDER.filter((k) => count.has(k)).map((k) => ({ kind: k, count: count.get(k) ?? 0 }));
  }, [sessions, kindOf]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (q && !`${s.title} ${s.sub} ${s.key} ${t(`chat.sessionFilter.${kindOf.get(s.key) ?? "other"}`)}`.toLowerCase().includes(q)) return false;
      return !kindFilter || (kindOf.get(s.key) ?? "other") === kindFilter;
    });
  }, [sessions, query, kindFilter, kindOf, t]);

  return (
    <div className="chat-session-menu" ref={rootRef}>
      <button
        type="button"
        className="chat-session-select"
        onClick={() => setOpen((o) => !o)}
        title={t("chat.switchAgentSession")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
      >
        <span className="session-menu__selected-title">{active?.title || t("chat.switchAgentSession")}
          {active?.time ? ` · ${active.time}` : ""}</span>
        {sessions.some(s => s.unread) && <span className="chat-agent__unread-dot session-menu__unread" role="img" aria-label={t("chat.unread")} />}
      </button>
      {open && (
        <div
          className="model-menu model-menu--catalog chat-composer-menu-surface session-menu ui-floating-surface"
          ref={popupRef}
          style={popupStyle}
        >
          <div className="model-menu__head">
            <div className={onExport ? "session-menu__search-row session-menu__search-row--with-export" : "session-menu__search-row"}>
              <div className="model-menu__search-field">
                <span className="model-menu__search-icon" aria-hidden="true"><IconSearch /></span>
                <input
                  className="model-menu__search"
                  aria-label={t("chat.sessionSearchPlaceholder")}
                  placeholder={t("chat.sessionSearchPlaceholder")}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoFocus
                />
              </div>
              {onExport && (
                <button
                  type="button"
                  className={`session-menu__create session-menu__export${exportOpen ? " is-active" : ""}`}
                  data-session-menu-export
                  title={t("chat.exportConversation")}
                  aria-label={t("chat.exportConversation")}
                  aria-expanded={exportOpen}
                  disabled={!canExport}
                  onClick={() => setExportOpen((current) => !current)}
                >
                  <IconDownload />
                </button>
              )}
              <button
                type="button"
                className="session-menu__create" data-icon-button=""
                title={t("chat.createTopic")}
                aria-label={t("chat.createTopic")}
                onClick={() => {
                  setOpen(false);
                  onCreate();
                }}
              >
                <IconPlus />
              </button>
            </div>
            {onExport && exportOpen && canExport && (
              <div className="session-menu__export-options" role="menu" aria-label={t("chat.exportConversation")}>
                <button
                  type="button"
                  role="menuitem"
                  className="session-menu__export-option"
                  data-session-menu-export-format="markdown"
                  onClick={() => {
                    setOpen(false);
                    onExport("markdown");
                  }}
                >
                  {t("chat.exportMarkdown")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="session-menu__export-option"
                  data-session-menu-export-format="json"
                  onClick={() => {
                    setOpen(false);
                    onExport("json");
                  }}
                >
                  {t("chat.exportJson")}
                </button>
              </div>
            )}
            {kinds.length > 1 && (
              <FilterTabs
                className="model-menu__tabs"
                ariaLabel={t("chat.switchAgentSession")}
                scrollable
                toggleOff=""
                value={kindFilter ?? ""}
                onChange={(v) => setKindFilter(v === "" ? null : (v as SessionCategory))}
                items={[
                  { value: "", label: t("chat.sessionFilterAll", { count: sessions.length }) },
                  ...kinds.map((k) => ({
                    value: k.kind,
                    label: `${t(`chat.sessionFilter.${k.kind}`)} ${k.count}`,
                    title: t(`chat.sessionFilter.${k.kind}`),
                  })),
                ]}
              />
            )}
          </div>
          <div className="model-menu__list" ref={listRef} id={listId} role="listbox" aria-label={t("chat.switchAgentSession")}>
            {visible.length === 0 && <div className="model-menu__empty">{t("chat.noSessionMatch")}</div>}
            {visible.map((s) => {
              const isActive = s.key === activeKey;
              return (
                <button
                  key={s.key}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={isActive ? "model-menu__item is-active" : "model-menu__item"}
                  onClick={() => {
                    onSelect(s.key);
                    setOpen(false);
                  }}
                  title={s.key}
                >
                  {/* 类型标记（"任务" / "灵感便签" …）：不分组之后，这是一条会话属于哪一类的
                      唯一线索——排在名字前面，一眼扫得出流水里混着什么。筛到某个 Tab 时整列
                      同类，标记纯属重复，撤掉把宽度让给标题。 */}
                  {!kindFilter && (
                    <span className="session-menu__kind">{t(`chat.sessionFilter.${kindOf.get(s.key) ?? "other"}`)}</span>
                  )}
                  <span className="model-menu__name session-menu__name">
                    <span className="session-menu__title">{s.title}</span>
                  </span>
                  {s.unread && <span className="chat-agent__unread-dot" role="img" aria-label={t("chat.unread")} />}
                  {s.time && <span className="model-menu__price">{s.time}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
