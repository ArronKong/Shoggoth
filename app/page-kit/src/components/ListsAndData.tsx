import React, { useContext, useState } from "react";
import { PageHostContext, resolveAssetUrl, seriesColor, useGrokTheme } from "../theme";
import { renderRichInline } from "./Shell";
import type {
  AvatarProps,
  AvatarStackProps,
  BulletListProps,
  ChecklistProps,
  CodeBlockProps,
  LinkCardsProps,
  ListItem,
  ListProps,
  MetricsProps,
  PropertiesProps,
  ProsConsProps,
  QuoteProps,
  RowsProps,
  StatusProps,
  StepsProps,
  TableCell,
  TableProps,
} from "../types";

function renderListItems(
  items: readonly ListItem[],
  kind: "bullet" | "number",
  depth: number,
  marker?: "pro" | "con",
): React.JSX.Element {
  return (
    <ul className={`spk-list${depth > 0 ? " spk-list--nested" : ""}`}>
      {items.map((raw, idx) => {
        const text = typeof raw === "string" ? raw : raw.text;
        const subItems = typeof raw === "string" ? undefined : raw.items;
        const subBullets = typeof raw === "string" ? false : raw.bullets === true;

        let prefix: React.ReactNode;
        if (kind === "number") {
          const label = depth === 0 ? `${idx + 1}.` : `${String.fromCharCode(97 + (idx % 26))}.`;
          prefix = <span className="spk-list-num">{label}</span>;
        } else if (marker === "pro" && depth === 0) {
          prefix = <span className="spk-list-marker-pro" aria-hidden="true">+</span>;
        } else if (marker === "con" && depth === 0) {
          prefix = <span className="spk-list-marker-con" aria-hidden="true">−</span>;
        } else {
          prefix = (
            <span
              className={`spk-list-bullet${depth > 0 ? " spk-list-bullet--hollow" : ""}`}
              aria-hidden="true"
            />
          );
        }

        return (
          <li key={idx} className="spk-list-item">
            {prefix}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>{typeof text === "string" ? renderRichInline(text) : text}</div>
              {subItems && subItems.length > 0
                ? renderListItems(
                    subItems,
                    kind === "number" && !subBullets ? "number" : "bullet",
                    depth + 1,
                  )
                : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function BulletList({ items, marker }: BulletListProps): React.JSX.Element {
  return renderListItems(items, "bullet", 0, marker);
}

export function NumberedList({ items }: ListProps): React.JSX.Element {
  return renderListItems(items, "number", 0);
}

export function Steps({ steps }: StepsProps): React.JSX.Element | null {
  if (!steps || steps.length === 0) return null;
  return (
    <div className="spk-steps">
      {steps.map((step, i) => (
        <div key={i} className="spk-step">
          <div className="spk-step-rail">
            <span className="spk-step-circle">{i + 1}</span>
            {i < steps.length - 1 ? <span className="spk-step-line" /> : null}
          </div>
          <div className="spk-step-body">
            <div className="spk-step-title">
              {typeof step.title === "string" ? renderRichInline(step.title) : step.title}
            </div>
            {step.detail ? (
              <div className="spk-step-detail">
                {typeof step.detail === "string" ? renderRichInline(step.detail) : step.detail}
              </div>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

export function Checklist({ items }: ChecklistProps): React.JSX.Element {
  return (
    <div className="spk-checklist" role="list">
      {items.map((item, i) => (
        <div key={i} className="spk-check-row" role="listitem">
          <div className="spk-check-left">
            <span
              className={`spk-check-box${item.done ? " spk-check-box--done" : ""}`}
              aria-label={item.done ? "已完成" : "未完成"}
            >
              {item.done ? (
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M2.5 6.2L5 8.7L9.5 3.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : null}
            </span>
            <span className={item.done ? "spk-check-text--done" : undefined}>
              {renderRichInline(item.text)}
            </span>
          </div>
          {item.meta ? <span className="spk-check-meta">{item.meta}</span> : null}
        </div>
      ))}
    </div>
  );
}

export function Status({ tone = "neutral", children }: StatusProps): React.JSX.Element {
  const titleText = typeof children === "string" ? children : undefined;
  return (
    <span className={`spk-status spk-status--${tone}`} title={titleText}>
      <span className="spk-status-dot" aria-hidden="true" />
      <span className="spk-status-label">{children}</span>
    </span>
  );
}

export function Rows({ rows }: RowsProps): React.JSX.Element {
  return (
    <div className="spk-rows">
      {rows.map((row, i) => (
        <div key={i} className="spk-row">
          {row.lead ? <span className="spk-row-lead">{row.lead}</span> : null}
          <div className="spk-row-main">
            <div className="spk-row-title-line">
              <span className="spk-row-title">{renderRichInline(row.title)}</span>
              {row.status ? (
                <Status tone={row.status.tone ?? "neutral"}>{row.status.label}</Status>
              ) : null}
            </div>
            {row.detail ? (
              <div className="spk-row-detail">{renderRichInline(row.detail)}</div>
            ) : null}
          </div>
          {row.meta ? <span className="spk-row-meta">{row.meta}</span> : null}
        </div>
      ))}
    </div>
  );
}

export function ProsCons({
  pros,
  cons,
  prosHeading = "Pros",
  consHeading = "Cons",
}: ProsConsProps): React.JSX.Element | null {
  const hasPros = pros && pros.length > 0;
  const hasCons = cons && cons.length > 0;
  if (!hasPros && !hasCons) return null;
  return (
    <div
      className="spk-proscons"
      style={!hasPros || !hasCons ? { gridTemplateColumns: "1fr" } : undefined}
    >
      {hasPros ? (
        <div className="spk-proscons-card">
          <h4 className="spk-proscons-heading">{prosHeading}</h4>
          <BulletList items={pros} marker="pro" />
        </div>
      ) : null}
      {hasCons ? (
        <div className="spk-proscons-card">
          <h4 className="spk-proscons-heading">{consHeading}</h4>
          <BulletList items={cons} marker="con" />
        </div>
      ) : null}
    </div>
  );
}

export function Quote({ children, cite }: QuoteProps): React.JSX.Element | null {
  if (!children) return null;
  return (
    <blockquote className="spk-quote">
      <div>{React.Children.map(children, (c) => renderRichInline(c))}</div>
      {cite ? <cite className="spk-quote-cite">— {cite}</cite> : null}
    </blockquote>
  );
}

export function CodeBlock({ children, maxHeight }: CodeBlockProps): React.JSX.Element | null {
  const [copied, setCopied] = useState(false);
  if (!children) return null;

  const handleCopy = () => {
    try {
      void navigator.clipboard?.writeText(children);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable inside sandbox
    }
  };

  return (
    <div className="spk-codeblock">
      <button type="button" className="spk-codeblock-copy" onClick={handleCopy}>
        {copied ? "已复制" : "复制"}
      </button>
      <pre
        className="spk-codeblock-pre"
        style={maxHeight ? { maxHeight } : undefined}
      >
        <code>{children}</code>
      </pre>
    </div>
  );
}

export function Properties({ items }: PropertiesProps): React.JSX.Element | null {
  if (!items || items.length === 0) return null;
  return (
    <dl className="spk-props" style={{ margin: 0 }}>
      {items.map((item, i) => (
        <div key={i} className="spk-prop-row">
          <dt className="spk-prop-label">{item.label}</dt>
          <dd className="spk-prop-value" style={{ margin: 0 }}>
            {typeof item.value === "string" ? renderRichInline(item.value) : item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function isTonedCell(cell: TableCell): cell is { text: string; tone?: "success" | "warning" | "danger" } {
  return (
    typeof cell === "object" &&
    cell !== null &&
    !React.isValidElement(cell) &&
    "text" in cell &&
    typeof (cell as { text: unknown }).text === "string"
  );
}

function looksNumeric(cell: TableCell): boolean {
  const str = typeof cell === "string" ? cell : isTonedCell(cell) ? cell.text : "";
  const trimmed = str.trim();
  if (!trimmed) return false;
  return /^[+-]?[\d¥$€£,.\s/%]+$/.test(trimmed);
}

export function Table({ columns, rows, emphasis, align }: TableProps): React.JSX.Element {
  const colCount = Math.max(
    columns.length,
    ...rows.map((r) => r.length),
  );
  const headers = Array.from({ length: colCount }, (_, i) => columns[i] ?? "");

  const resolvedAlign = headers.map((_, colIdx) => {
    const explicit = align?.[colIdx];
    if (explicit === "start") return "left";
    if (explicit === "end") return "right";
    if (colIdx === 0) return "left";
    const sample = rows.slice(0, 8).map((r) => r[colIdx]).filter((v) => v !== undefined);
    const numRatio = sample.length ? sample.filter(looksNumeric).length / sample.length : 0;
    return numRatio >= 0.6 ? "right" : "left";
  });

  return (
    <div className="spk-table-wrap">
      <table className="spk-table">
        <thead>
          <tr>
            {headers.map((col, i) => (
              <th
                key={i}
                className={col.length > 24 ? "spk-table-cell--long" : undefined}
                style={{ textAlign: resolvedAlign[i] as "left" | "right" }}
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rIdx) => (
            <tr key={rIdx}>
              {headers.map((_, cIdx) => {
                const cell = row[cIdx];
                const isEmph = emphasis === cIdx;
                let content: React.ReactNode = cell as React.ReactNode;
                let toneClass = "";
                if (isTonedCell(cell)) {
                  content = cell.text;
                  if (cell.tone) toneClass = ` spk-tone-${cell.tone}`;
                }
                const longText = typeof content === "string" && content.length > 24;
                return (
                  <td
                    key={cIdx}
                    className={`${isEmph ? "spk-table-emphasis" : ""}${toneClass}${longText ? " spk-table-cell--long" : ""}`}
                    style={{
                      textAlign: resolvedAlign[cIdx] as "left" | "right",
                      whiteSpace: resolvedAlign[cIdx] === "right" && looksNumeric(cell) ? "nowrap" : undefined,
                      color: cIdx === 0 && !isEmph && !toneClass ? "var(--spk-text-secondary)" : undefined,
                    }}
                  >
                    {content}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LinkCards({ links, numbered = false }: LinkCardsProps): React.JSX.Element | null {
  const host = useContext(PageHostContext);
  if (!links || links.length === 0) return null;

  return (
    <div className="spk-linkcards">
      {links.map((link, i) => {
        const markUrl = resolveAssetUrl(link.mark, host.assets);
        const meta = [link.site, link.date].filter(Boolean).join(" · ");
        return (
          <a
            key={`${link.href}-${i}`}
            className="spk-linkcard"
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (host.onExternalLink) {
                e.preventDefault();
                host.onExternalLink(link.href);
              }
            }}
          >
            <span className="spk-linkcard-tile">
              {numbered ? (
                i + 1
              ) : markUrl ? (
                <img src={markUrl} alt="" style={{ width: 16, height: 16, objectFit: "contain" }} />
              ) : (
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <path d="M6.5 9.5L9.5 6.5M7 4.5L8.4 3.1a2.8 2.8 0 014 4L11 8.5M9 11.5L7.6 12.9a2.8 2.8 0 01-4-4L5 7.5" strokeLinecap="round" />
                </svg>
              )}
            </span>
            <div className="spk-linkcard-body">
              <div className="spk-linkcard-title">{link.title}</div>
              {meta ? <div className="spk-linkcard-meta">{meta}</div> : null}
            </div>
            <svg className="spk-linkcard-arrow" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M5 11L11 5M6 5h5v5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </a>
        );
      })}
    </div>
  );
}

export function Metrics({ metrics }: MetricsProps): React.JSX.Element {
  const cols = Math.min(4, Math.max(1, metrics.length));
  return (
    <div
      className="spk-metrics"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
    >
      {metrics.map((m, i) => (
        <div key={i} className="spk-metric">
          <div className="spk-metric-value">{m.value}</div>
          <div className="spk-metric-label">{m.label}</div>
          {m.detail ? (
            <div className={`spk-metric-detail${m.tone ? ` spk-tone-${m.tone}` : ""}`}>
              {m.detail}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function initialsOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  // CJK: take last 1-2 characters or first char
  if (/[\u4e00-\u9fff]/.test(trimmed)) {
    return trimmed.slice(-1);
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

function hashHueIndex(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return h % 3;
}

export function Avatar({ name, size = 32, neutral = false }: AvatarProps): React.JSX.Element {
  const theme = useGrokTheme();
  const bg = neutral ? theme.fill.secondary : seriesColor(theme, hashHueIndex(name));
  const fg = neutral ? theme.text.secondary : theme.text.onColor;
  return (
    <span
      title={name}
      aria-label={name}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: 9999,
        background: bg,
        color: fg,
        fontSize: Math.round(size * 0.42),
        fontWeight: 600,
        flexShrink: 0,
        userSelect: "none",
      }}
    >
      {initialsOf(name)}
    </span>
  );
}

export function AvatarStack({
  people,
  max = 3,
  size = 32,
  label,
}: AvatarStackProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  if (!people || people.length === 0) return null;
  const visible = people.slice(0, Math.max(1, max));
  const overflow = Math.max(0, people.length - visible.length);
  const overlap = Math.round(size * 0.25);

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
      <div style={{ display: "inline-flex", alignItems: "center" }}>
        {visible.map((p, i) => (
          <span
            key={`${p.name}-${i}`}
            style={{
              marginLeft: i === 0 ? 0 : -overlap,
              borderRadius: 9999,
              boxShadow: `0 0 0 2px ${theme.bg.base}`,
              display: "inline-flex",
            }}
          >
            <Avatar name={p.name} size={size} />
          </span>
        ))}
        {overflow > 0 ? (
          <span
            title={people.slice(visible.length).map((p) => p.name).join("、")}
            style={{
              marginLeft: -overlap,
              width: size,
              height: size,
              borderRadius: 9999,
              background: theme.dataviz.other,
              color: theme.text.onColor,
              boxShadow: `0 0 0 2px ${theme.bg.base}`,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: Math.round(size * 0.36),
              fontWeight: 600,
            }}
          >
            +{overflow}
          </span>
        ) : null}
      </div>
      {label ? (
        <div style={{ display: "flex", flexDirection: "column" }}>
          <span style={{ fontSize: 14, lineHeight: "19px", fontWeight: 500, color: theme.text.primary }}>
            {label}
          </span>
          <span style={{ fontSize: 12, lineHeight: "16px", color: theme.text.tertiary }}>
            {visible.map((p) => p.name).join("、")}
            {overflow > 0 ? ` 等 ${people.length} 人` : ""}
          </span>
        </div>
      ) : null}
    </div>
  );
}
