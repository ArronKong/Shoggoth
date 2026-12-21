import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import registry from "../../../../../dashboard-components.json";
import { TextInput } from "../../../components/Field";
import FilterTabs from "../../../components/FilterTabs";
import { NAV_ICON_COMPONENTS } from "../../../components/NavIcons";
import { SkeletonShape, SkeletonStatus } from "../../../components/Skeleton";
import { useNavigationRequest } from "../../../lib/navigation-guard";
import { fmtCost } from "../../usage/charts";
import styles from "./ContentCards.module.css";

// The VibeDesign card contract keeps the header and the content slot separate.
function Card({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      className={styles.card}
      aria-labelledby={id}
      data-surface="card"
      data-shoggoth="Card"
      data-ds="Card"
      data-ds-props="showHeader=true;showFooter=false"
    >
      <header>
        <h2 id={id}>{title}</h2>
        {action}
      </header>
      <div className={styles.body} data-ds-slot="Content" data-shoggoth-slot="Content">
        {children}
      </div>
    </section>
  );
}

export function NoteCard({ title, text }: { title: string; text: string }) {
  return (
    <Card title={title}>
      <p className={styles.note} data-selectable-text>
        {text}
      </p>
    </Card>
  );
}

function RowFilter({
  title,
  value,
  onChange,
}: {
  title: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { i18n } = useTranslation();
  const label = i18n.language.startsWith("zh") ? "筛选" : "Filter";
  return (
    <TextInput
      type="search"
      data-ds="Input"
      className={styles.search}
      aria-label={`${title} · ${label}`}
      placeholder={label}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  );
}

function NoMatches() {
  const { i18n } = useTranslation();
  return (
    <div className={styles.empty} role="status">
      {i18n.language.startsWith("zh") ? "没有匹配的记录" : "No matches"}
    </div>
  );
}

export function ChecklistCard({
  title,
  items,
  checked,
  onChange,
}: {
  title: string;
  items: string[];
  checked: string[];
  onChange: (next: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const term = items.length > 20 ? query.trim().toLowerCase() : "";
  const shown = term ? items.filter((item) => item.toLowerCase().includes(term)) : items;
  const done = items.filter((item) => checked.includes(item));
  return (
    <Card
      title={title}
      action={
        <span className={styles.count} aria-live="polite">
          <progress value={done.length} max={items.length || 1} aria-label={title} />
          {done.length} / {items.length}
        </span>
      }
    >
      {items.length > 20 && <RowFilter title={title} value={query} onChange={setQuery} />}
      {!shown.length && <NoMatches />}
      {shown.map((item) => {
        const selected = done.includes(item);
        return (
          <label
            key={item}
            className={styles.item}
            data-ds="Checkbox"
            data-ds-props={`checked=${selected};disabled=false;showLabel=true`}
          >
            <input
              type="checkbox"
              checked={selected}
              onChange={(event) =>
                onChange(
                  event.currentTarget.checked
                    ? [...done, item]
                    : done.filter((name) => name !== item),
                )
              }
            />
            <span>{item}</span>
          </label>
        );
      })}
    </Card>
  );
}

// Limit destinations to the visible application routes. Never interpret a
// generated value as a URL, hash, query, command, or unregistered deep link.
export function ShortcutsCard({ title, targets }: { title: string; targets: string[] }) {
  const { t } = useTranslation();
  const navigate = useNavigationRequest();
  return (
    <Card title={title}>
      <div className={styles.links}>
        {targets
          .filter((target) => registry.targets.includes(target))
          .map((target) => {
            const path = `/${target}`;
            const Icon = NAV_ICON_COMPONENTS[path];
            return (
              <button
                key={target}
                type="button"
                data-ds="Button"
                className={styles.link}
                onClick={() => navigate(path)}
              >
                <Icon className="nav-icon" />
                {t(target === "inspirations" ? "nav.inspiration" : `nav.${target}`)}
              </button>
            );
          })}
      </div>
    </Card>
  );
}

export function TableCard({
  title,
  columns,
  rows,
}: {
  title: string;
  columns: string[];
  rows: string[][];
}) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const results = term
    ? rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(term)))
    : rows;
  return (
    <Card title={title} action={<RowFilter title={title} value={query} onChange={setQuery} />}>
      <table className={styles.table} aria-label={title} data-selectable-text>
        <thead>
          <tr>
            {columns.map((label, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
              <th key={i} data-ds="TableHeaderCell" scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {results.map((row, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
            <tr key={i}>
              {row.map((cell, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                <td key={j} data-ds="TableCell">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!results.length && <NoMatches />}
    </Card>
  );
}

type Metric = "tokens" | "cost";
type Day = { date: string; tokens: number; cost: number | null };

export function UsageTrendCard({
  title,
  metric,
  days,
  loading,
}: {
  title: string;
  metric: Metric;
  days: Day[];
  loading: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [selection, setSelection] = useState<Metric>(metric);
  const [pinned, setPinned] = useState("");
  const [hovered, setHovered] = useState("");
  const recent = days.slice(-7);
  const selected = recent.find((day) => day.date === pinned) ?? recent.at(-1);
  const current = recent.find((day) => day.date === hovered) ?? selected;
  const max = Math.max(0, ...recent.map((day) => day[selection] ?? 0));
  const format = (value: number | null) =>
    value === null
      ? "—"
      : selection === "cost"
        ? fmtCost(value)
        : value.toLocaleString(i18n.language);
  const tabs = [
    { value: "tokens", label: t("usage.thTokens") },
    { value: "cost", label: t("usage.totalCost") },
  ];
  return (
    <Card
      title={title}
      action={
        <FilterTabs
          className={styles.tabs}
          value={selection}
          items={tabs}
          ariaLabel={title}
          onChange={(value) => setSelection(value === "cost" ? "cost" : "tokens")}
        />
      }
    >
      {loading ? (
        <SkeletonStatus>
          <SkeletonShape style={{ height: 132, width: "100%" }} />
        </SkeletonStatus>
      ) : !current ? (
        <div className={styles.empty}>{t("usage.noData")}</div>
      ) : (
        <div className={styles.trend}>
          <div className={styles.readout}>
            <span>{format(current[selection])}</span>
            <time dateTime={current.date}>{current.date}</time>
          </div>
          <div className={styles.days} onPointerLeave={() => setHovered("")}>
            {recent.map((day) => {
              const value = day[selection];
              return (
                <button
                  type="button"
                  key={day.date}
                  className={styles.day}
                  data-active={current === day}
                  aria-pressed={selected === day}
                  aria-label={`${day.date} · ${format(value)}`}
                  onPointerEnter={() => setHovered(day.date)}
                  onFocus={() => setHovered(day.date)}
                  onBlur={() => setHovered("")}
                  onClick={() => setPinned(day.date)}
                >
                  <span className={styles.column}>
                    {value === null ? (
                      "—"
                    ) : (
                      <span
                        className={styles.bar}
                        style={{ height: max > 0 ? `${(value / max) * 100}%` : 0 }}
                      />
                    )}
                  </span>
                  <time dateTime={day.date}>
                    <span>{day.date.slice(5, 7)}/</span>
                    {day.date.slice(8)}
                  </time>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}
