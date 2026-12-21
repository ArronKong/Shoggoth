import { IconCheck } from "../components/ActionIcons";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import BackendTabIcon from "../components/BackendTabIcon";
import FilterTabs from "../components/FilterTabs";
import FusionLoader from "../components/FusionLoader";
import pickerStyles from "../components/Picker.module.css";
import { IconModel, IconSearch } from "./chatIcons";
import { useComposerPopupPosition } from "../lib/useComposerPopupPosition";
import { useScrollFade } from "../lib/useScrollFade";
import "./ChatModelMenu.css";

export interface ModelMenuChoice {
  id: string;
  name: string;
  provider?: string;
  providerName?: string;
  bindingId?: string;
  /** Source within one Binding when it offers several (opaque; echoed on selection). */
  modelProviderRef?: string;
  runtime?: string;
  runtimeName?: string;
  isDefault?: boolean;
  disabled?: boolean;
  available?: boolean;
  inputTokenLimit?: number;
  reasoning?: boolean;
  pricing?: { input?: string; output?: string; cache?: string | null; free?: boolean };
}

// 将后端给出的价格字段压缩成菜单里可扫描的短标签。
function priceLabel(m: ModelMenuChoice, t: TFunction): string | null {
  if (m.pricing?.free) return t("models.free");
  if (m.pricing?.input) return `${m.pricing.input}/M`;
  return null;
}

// Composer 模型选择器：用可搜索、按 provider 分组的弹层替换原生 <select>。
// 原生会话可提供 Runtime 分组；展示与搜索仍复用同一套菜单。
export default function ChatModelMenu({
  models,
  activeModel,
  activeProvider,
  activeBindingId,
  activeModelProviderRef,
  providerNames,
  runtimeGroups,
  onSelect,
  disabled,
  pending,
  loading,
  loadError,
  onRefresh,
  recoveryRequiredTokens,
  onDismissRecovery,
  selectedRefs,
  triggerLabel,
  emptyLabel,
  portalInDialog,
  portalTo,
  popupBoundary = "panel",
  labelledBy,
  buttonRef,
}: {
  buttonRef?: React.RefObject<HTMLButtonElement>;
  models: ModelMenuChoice[];
  activeModel: string;
  activeProvider?: string;
  activeBindingId?: string;
  /** Display names only; Provider identities are preserved in selections. */
  providerNames?: Record<string, string>;
  runtimeGroups?: Array<{
    runtime: string;
    bindingId?: string;
    name: string;
    available: boolean;
    unavailableSource?: string;
  }>;
  onSelect: (id: string, provider?: string, bindingId?: string, modelProviderRef?: string) => void;
  /** Source of the active choice on activeBindingId (absent = the Binding's default source). */
  activeModelProviderRef?: string;
  disabled?: boolean;
  pending?: boolean;
  loading?: boolean;
  loadError?: boolean;
  onRefresh?: () => void;
  recoveryRequiredTokens?: number;
  onDismissRecovery?: () => void;
  /**
   * 多选模式（Agent 页的 fallback 链）：给一组 "<provider>/<id>" 引用，菜单对每个
   * 命中项打 ✓，点击当作「切换」交给 onSelect，且**点完不关**——可以连选多个。
   * 不传 = 原来的单选行为（聊天页两处调用不受影响）。
   */
  selectedRefs?: string[];
  /** 多选模式下触发钮的固定文案（单选时钮显示当前模型名）。 */
  triggerLabel?: string;
  /** 单选表单可显式回到“继承默认模型”；聊天热切换不传，保持原行为。 */
  emptyLabel?: string;
  /** 表单位于可滚动 Modal 时，把菜单挂到 Dialog 面板，避免被 body overflow 裁掉。 */
  portalInDialog?: boolean;
  /** A positioned ancestor outside the trigger's scrolling area. */
  portalTo?: string;
  /** A compact dialog can let its menu extend past the panel while retaining its focus trap. */
  popupBoundary?: "panel" | "viewport";
  /** ID of the surrounding field label. */
  labelledBy?: string;
}) {
  const { t } = useTranslation();
  const triggerLabelId = useId();
  const [open, setOpen] = useState(false);
  const wasOpen = useRef(false);
  const [query, setQuery] = useState("");
  // null = 全部；否则只显示该 provider 的模型。与搜索框叠加生效。
  const [providerFilter, setProviderFilter] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const localTrigger = useRef<HTMLButtonElement>(null);
  const triggerRef = buttonRef ?? localTrigger;
  const popupRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [popupHost, setPopupHost] = useState<HTMLElement | null>(null);
  const [popupStyle, setPopupStyle] = useState<CSSProperties | undefined>();
  const portalSelector = portalTo ?? (portalInDialog ? "[role=dialog]" : undefined);
  const composerPopupStyle = useComposerPopupPosition(open && !portalSelector, rootRef, popupRef);

  useEffect(() => {
    if (!open && wasOpen.current) onDismissRecovery?.();
    wasOpen.current = open;
  }, [open, onDismissRecovery]);

  // 打开（或菜单先开、模型后到）时把列表滚到当前选中模型（居中）——长目录里选中项
  // 多半在视口外，打开即见才对得上「查看/切换当前模型」的心智。手动算滚动量而非
  // scrollIntoView（后者会连带滚动页面级祖先），且不做 smooth（打开瞬间应直接就位）。
  // 只依赖 open/models：用户随后的筛选/搜索不重新定位。
  // 注意【不动 Tab 行】：Tab 是筛选器不是位置指示器——打开时选中的筛选恒为最左的
  // 「全部」，把 Tab 行滚到当前模型的 provider 会把选中态挤出视野（用户实测指出）；
  // 「当前模型属于谁」由列表居中 + 分组标题表达。
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      const list = listRef.current;
      const item = list?.querySelector<HTMLElement>(".model-menu__item.is-active");
      if (list && item) {
        const delta = item.getBoundingClientRect().top - list.getBoundingClientRect().top;
        list.scrollTop += delta - (list.clientHeight - item.clientHeight) / 2;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open, models.length, popupHost]);

  // Portal 到可滚动 Dialog 后，原生 autoFocus 会为了“露出”输入框而回卷 Modal body，
  // 连带把触发器推到视口外。显式 preventScroll 既保留打开即搜索，也保持菜单定位稳定。
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(raf);
  }, [open, popupHost]);

  // 弹层关闭时清空搜索与 provider 筛选；打开后监听外部点击和 Escape，避免焦点留在过期菜单里。
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useEffect(() => {
    if (!open) {
      setQuery("");
      setProviderFilter(null);
      return;
    }
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        !popupRef.current?.contains(target)
      )
        setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      if (portalInDialog) e.stopPropagation();
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, portalInDialog);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, portalInDialog);
    };
  }, [open, portalInDialog]);

  // Chat keeps the popup in place and aligns it to the composer frame. Forms
  // portal outside their scrolling body without leaving the owning panel.
  // Adding or removing fallback chips can move the trigger without resizing it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: preserve existing React hook dependency list
  useLayoutEffect(() => {
    if (!open) {
      setPopupHost(null);
      setPopupStyle(undefined);
      return;
    }
    if (!portalSelector) {
      setPopupHost(null);
      setPopupStyle(undefined);
      return;
    }
    const trigger = triggerRef.current;
    const host = trigger?.closest<HTMLElement>(portalSelector);
    if (!trigger || !host) return;
    setPopupHost(host);
    const position = () => {
      const triggerRect = trigger.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      const preferredHeight = Math.min(440, window.innerHeight * 0.84);
      const viewportGap = 18;
      const popupGap = 8;
      const boundaryLeft = Math.max(8, hostRect.left);
      const boundaryRight = Math.min(window.innerWidth - 8, hostRect.right);
      const width = Math.min(
        424,
        window.innerWidth * 0.84,
        Math.max(0, boundaryRight - boundaryLeft),
      );
      const boundaryTop =
        popupBoundary === "viewport"
          ? viewportGap
          : Math.max(viewportGap, hostRect.top + viewportGap);
      const boundaryBottom =
        popupBoundary === "viewport"
          ? window.innerHeight - viewportGap
          : Math.max(
              boundaryTop,
              Math.min(window.innerHeight - viewportGap, hostRect.bottom - viewportGap),
            );
      const aboveEdge = Math.min(boundaryBottom, triggerRect.top - popupGap);
      const belowEdge = Math.max(boundaryTop, triggerRect.bottom + popupGap);
      const spaceAbove = Math.max(0, aboveEdge - boundaryTop);
      const spaceBelow = Math.max(0, boundaryBottom - belowEdge);
      const opensUp = spaceAbove >= preferredHeight || spaceAbove > spaceBelow;
      const height = Math.min(preferredHeight, opensUp ? spaceAbove : spaceBelow);
      const left =
        Math.max(boundaryLeft, Math.min(triggerRect.left, boundaryRight - width)) - hostRect.left;
      const top = (opensUp ? aboveEdge - height : belowEdge) - hostRect.top;
      setPopupStyle({
        position: "absolute",
        left,
        top,
        bottom: "auto",
        width,
        height,
        zIndex: 200,
      });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(host);
    observer.observe(trigger);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [open, portalSelector, popupBoundary, selectedRefs?.length]);

  // Preserve a known Provider identity even when its model has disappeared.
  // Bare-id compatibility is only for catalogues with no Provider identities.
  const multi = Array.isArray(selectedRefs);
  const selectedSet = useMemo(() => new Set(selectedRefs || []), [selectedRefs]);
  const providerQualified = !!activeProvider && models.some((m) => !!m.provider);
  const isActiveChoice = (m: ModelMenuChoice) =>
    multi
      ? selectedSet.has(m.provider ? `${m.provider}/${m.id}` : m.id)
      : m.id === activeModel &&
        (activeBindingId
          ? m.bindingId === activeBindingId && m.modelProviderRef === activeModelProviderRef
          : !providerQualified || (m.provider || "") === activeProvider);
  const active = models.find((m) => isActiveChoice(m));
  const activeLabel = triggerLabel || active?.name || activeModel || t("chat.switchModel");
  const OTHER = t("chat.otherProvider");

  // Tab 行用的 provider 全集：取自全部模型（不随搜索词变化，避免打字时 Tab 抖动）。
  // 顺序与分组一致——字母序、「其他」殿后。
  const providers = useMemo(() => {
    if (runtimeGroups) return runtimeGroups.map((group) => group.bindingId || group.runtime);
    const set = new Set<string>();
    for (const m of models) set.add((m.provider || "").trim() || OTHER);
    return [...set].sort((a, b) => (a === OTHER ? 1 : b === OTHER ? -1 : a.localeCompare(b)));
  }, [models, OTHER, runtimeGroups]);
  const catalogProviderNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const model of models) {
      if (model.provider && model.providerName && !names.has(model.provider))
        names.set(model.provider, model.providerName);
    }
    return names;
  }, [models]);
  const groupDisplay = (id: string) => {
    const group = runtimeGroups?.find((group) => (group.bindingId || group.runtime) === id);
    const label = group?.name || providerNames?.[id] || catalogProviderNames.get(id) || id;
    // The bundled Shoggoth harness and local Codex share the same runtime ID.
    const iconId =
      group?.runtime === "codex" && group.name === "Shoggoth" ? "shoggoth" : group?.runtime;
    return { label, iconId };
  };
  const renderGroupLabel = (id: string) => {
    const { label, iconId } = groupDisplay(id);
    if (!iconId) return label;
    return (
      <span className="model-menu__label-content">
        <BackendTabIcon backend={iconId} label={label} />
        {label}
      </span>
    );
  };
  // 只点名失败的 Runtime：一个分组失败不应让其它已加载的分组看起来也失败了。
  const failedGroups =
    runtimeGroups?.filter(
      (group) =>
        (!group.available || group.unavailableSource) &&
        (!providerFilter || (group.bindingId || group.runtime) === providerFilter),
    ) ?? [];
  const catalogFailed = loadError || failedGroups.length > 0;

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byProv = new Map<string, ModelMenuChoice[]>();
    for (const m of models) {
      if (
        q &&
        !`${m.name} ${m.id} ${m.runtimeName || ""} ${m.provider || ""} ${m.providerName || ""} ${providerNames?.[m.provider || ""] || ""}`
          .toLowerCase()
          .includes(q)
      )
        continue;
      const key = (runtimeGroups ? m.bindingId || m.runtime : m.provider)?.trim() || OTHER;
      // provider Tab 筛选与搜索框叠加：选中某 provider 时只留该组。
      if (providerFilter && key !== providerFilter) continue;
      const bucket = byProv.get(key);
      if (bucket) bucket.push(m);
      else byProv.set(key, [m]);
    }
    const entries = [...byProv.entries()].sort(([a], [b]) =>
      runtimeGroups
        ? providers.indexOf(a) - providers.indexOf(b)
        : a === OTHER
          ? 1
          : b === OTHER
            ? -1
            : a.localeCompare(b),
    );
    return entries.map(([provider, items]) => ({ provider, items }));
  }, [models, query, providerFilter, OTHER, runtimeGroups, providers, providerNames]);

  const listContent = useMemo(
    () => [groups, loading, catalogFailed, emptyLabel],
    [groups, loading, catalogFailed, emptyLabel],
  );
  const { ref: observeList, ...listFade } = useScrollFade(open, listContent);
  const setList = useCallback(
    (element: HTMLDivElement | null) => {
      listRef.current = element;
      observeList(element);
    },
    [observeList],
  );

  return (
    <div className="chat-model-menu" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="chat-pill chat-pill--select chat-pill--icon-label chat-pill--model"
        onClick={() => {
          if (pending) return;
          if (!open) onRefresh?.();
          setOpen(!open);
        }}
        disabled={disabled}
        aria-disabled={pending || undefined}
        aria-busy={pending || undefined}
        aria-labelledby={labelledBy ? `${labelledBy} ${triggerLabelId}` : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={
          active?.runtimeName
            ? `${active.runtimeName} / ${activeModel}`
            : activeProvider
              ? `${groupDisplay(activeProvider).label} / ${activeModel}`
              : t("chat.switchModel")
        }
      >
        <span className="chat-pill__icon" aria-hidden="true">
          <IconModel />
        </span>
        <span className="chat-pill__label" id={labelledBy ? triggerLabelId : undefined}>
          {activeLabel}
        </span>
      </button>
      {open &&
        (() => {
          const popup = (
            <div
              className={`model-menu model-menu--catalog chat-composer-menu-surface ui-floating-surface${popupHost ? " model-menu--portal" : ""}`}
              role="listbox"
              data-filtered={providerFilter !== null || undefined}
              aria-label={labelledBy ? undefined : t("chat.switchModel")}
              aria-labelledby={labelledBy}
              ref={popupRef}
              style={portalSelector ? popupStyle : composerPopupStyle}
            >
              {/* 不滚动的头部：搜索框 + provider 筛选 Tab。占 grid 第一行(auto)，
              列表始终落在第二行(1fr)滚动——单一滚动条不受 Tab 有无影响。 */}
              <div className="model-menu__head">
                <div className="model-menu__search-field">
                  <span className="model-menu__search-icon" aria-hidden="true">
                    <IconSearch />
                  </span>
                  <input
                    ref={searchRef}
                    className="model-menu__search"
                    aria-label={t("chat.modelSearchPlaceholder")}
                    placeholder={t("chat.modelSearchPlaceholder")}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
                {/* 与 Dashboard 活动流筛选同一个组件（FilterTabs）：
                provider 多时横向滚动；再点当前项回落到「全部」（toggleOff=""）。 */}
                {providers.length > 1 || runtimeGroups?.length ? (
                  <FilterTabs
                    className="model-menu__tabs"
                    ariaLabel={t("chat.switchModel")}
                    scrollable
                    fadeEdges
                    centerOnEdgeSelection
                    toggleOff=""
                    value={providerFilter ?? ""}
                    onChange={(v) => setProviderFilter(v === "" ? null : v)}
                    items={[
                      { value: "", label: t("chat.modelFilterAll") },
                      ...providers.map((value) => {
                        const { label, iconId } = groupDisplay(value);
                        return {
                          value,
                          label,
                          title: label,
                          leadingIcon: iconId ? (
                            <BackendTabIcon backend={iconId} label={label} />
                          ) : undefined,
                        };
                      }),
                    ]}
                  />
                ) : null}
              </div>
              <div
                className={`model-menu__list ${pickerStyles.scrollFade}`}
                ref={setList}
                {...listFade}
              >
                {!multi && emptyLabel && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={!activeModel}
                    className={!activeModel ? "model-menu__item is-active" : "model-menu__item"}
                    onClick={() => {
                      onSelect("", undefined);
                      setOpen(false);
                    }}
                  >
                    <span className="model-menu__name">{emptyLabel}</span>
                  </button>
                )}
                {loading && groups.length > 0 && (
                  <div className="model-menu__provisional" role="status">
                    {t("chat.loadingModels")}
                  </div>
                )}
                {!loading && catalogFailed && (
                  <div className="model-menu__error" role="alert">
                    <span>
                      {loadError || failedGroups.length === 0
                        ? t("chat.modelLoadFailed")
                        : t("chat.runtimeModelLoadFailed", {
                            names: failedGroups
                              .map((group) => group.unavailableSource ?? group.name)
                              .join(" / "),
                          })}
                    </span>
                    {onRefresh && (
                      <button type="button" onClick={onRefresh}>
                        {t("chat.reloadModels")}
                      </button>
                    )}
                  </div>
                )}
                {groups.length === 0 && (loading || !catalogFailed) && (
                  <div className="model-menu__empty">
                    {loading ? (
                      <FusionLoader size="sm" label={t("chat.loadingModels")} />
                    ) : !query && (providerFilter || models.length === 0) ? (
                      t("chat.modelCatalogEmpty")
                    ) : (
                      t("chat.noModelMatch")
                    )}
                  </div>
                )}
                {groups.map((g) => (
                  <Fragment key={g.provider}>
                    {providerFilter === null && (
                      <div className="model-menu__label">{renderGroupLabel(g.provider)}</div>
                    )}
                    {g.items.map((m) => {
                      const price = priceLabel(m, t);
                      const isActive = isActiveChoice(m);
                      const mayFit =
                        recoveryRequiredTokens !== undefined &&
                        !isActive &&
                        !m.disabled &&
                        m.available !== false &&
                        m.inputTokenLimit !== undefined &&
                        m.inputTokenLimit >= recoveryRequiredTokens;
                      return (
                        <button
                          key={`${m.bindingId || m.provider || ""}:${m.modelProviderRef ?? ""}:${m.id}`}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          disabled={disabled || m.disabled || m.available === false}
                          className={isActive ? "model-menu__item is-active" : "model-menu__item"}
                          onClick={() => {
                            if (m.bindingId)
                              onSelect(m.id, m.provider, m.bindingId, m.modelProviderRef);
                            else onSelect(m.id, m.provider);
                            if (!multi) {
                              setOpen(false); // 多选:留着菜单继续挑
                              if (portalSelector)
                                triggerRef.current?.focus({ preventScroll: true });
                            }
                          }}
                          title={m.id}
                        >
                          <span className="model-menu__name">{m.name || m.id}</span>
                          {mayFit && (
                            <span
                              className="model-menu__tag"
                              title={t("chat.recoveryModelFitHint")}
                            >
                              {t("chat.recoveryModelMayFit")}
                            </span>
                          )}
                          {price && <span className="model-menu__price">{price}</span>}
                          {multi && isActive && (
                            <IconCheck className="model-menu__check" size={14} />
                          )}
                        </button>
                      );
                    })}
                  </Fragment>
                ))}
              </div>
            </div>
          );
          return popupHost ? createPortal(popup, popupHost) : popup;
        })()}
    </div>
  );
}
