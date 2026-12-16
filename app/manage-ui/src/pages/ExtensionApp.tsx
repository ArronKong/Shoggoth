import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  nativeExtensions,
  type ExtensionManifest,
  type ExtensionTool,
} from "../api/nativeExtensions";
import { Field, Option, Select, TextArea, TextInput } from "../components/Field";
import PillTabs from "../components/PillTabs";
import { useToast } from "../components/ui";
import s from "./ExtensionApp.module.css";

type AppProps = {
  manifest: ExtensionManifest;
  revision: number;
  localize: (text: string) => string;
  disabled: boolean;
  busy: boolean;
  setBusy: (value: boolean) => void;
};
type Sheet = { values: Record<string, string>; output?: unknown; error?: string };
type Report = {
  type: "report";
  title: string;
  value: string;
  subtitle: string;
  columns: string[];
  rows: string[][];
  note?: string;
};

function initialSheet(tool: ExtensionTool): Sheet {
  if (!tool.view) return { values: {} };
  const [key] = Object.keys(tool.inputSchema.properties);
  return { values: { [key]: tool.view.sample } };
}

// Only the host creates markup. Unknown or malformed output is displayed as plain JSON.
function isReport(output: unknown): output is Report {
  if (!output || typeof output !== "object") return false;
  const { type, title, value, subtitle, columns, rows, note } = output as Partial<Report>;
  const strings = (items: unknown): items is string[] =>
    Array.isArray(items) && items.every((item) => typeof item === "string");
  return (
    type === "report" &&
    strings([title, value, subtitle]) &&
    (note === undefined || typeof note === "string") &&
    strings(columns) &&
    columns.length > 0 &&
    columns.length <= 16 &&
    Array.isArray(rows) &&
    rows.length <= 200 &&
    rows.every((row) => strings(row) && row.length === columns.length)
  );
}

function ReportView({ report }: { report: Report }) {
  const { title, value, subtitle, columns, rows, note } = report;
  const amounts = rows.map((row) => row.at(-1)!);
  const largest = amounts.every((text) => /^\d+(?:\.\d+)?$/.test(text))
    ? Math.max(0, ...amounts.map(Number))
    : 0;
  return (
    <>
      <div className={s.stat}>
        <div>{title}</div>
        <strong>{value}</strong>
        <div className={s.caption}>{subtitle}</div>
      </div>
      {!!rows.length && (
        <div className={s.tableScroll}>
          <table aria-label={title}>
            <thead>
              <tr>
                {columns.map((label, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                  <th scope="col" key={i}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                <tr key={i}>
                  {row.map((cell, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                    <td key={j}>
                      {cell}
                      {j === 0 && largest > 0 && Number.isFinite(largest) && (
                        <span aria-hidden="true" className={s.bar}>
                          <span style={{ width: `${100 * (Number(amounts[i]) / largest)}%` }} />
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {note && <p className={s.caption}>{note}</p>}
    </>
  );
}

export default function ExtensionApp({
  manifest,
  revision,
  localize,
  disabled,
  busy,
  setBusy,
}: AppProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const outputRef = useRef<HTMLElement>(null);
  const [name, select] = useState(manifest.tools[0].name);
  const [sheets, setSheets] = useState<Record<string, Sheet>>(() =>
    Object.fromEntries(manifest.tools.map((tool) => [tool.name, initialSheet(tool)])),
  );
  const tool = manifest.tools.find((item) => item.name === name)!;
  const fields = Object.entries(tool.inputSchema.properties);
  const { values, output, error } = sheets[name];
  const view = tool.view;
  const action = view ? localize(view.action) : t("nativeExtensions.runTool");
  const tabs = manifest.tools.map((item) => ({
    value: item.name,
    label: item.view ? localize(item.view.title) : item.name,
    id: `tool-${item.name}`,
    panelId: "extension-panel",
  }));
  const update = (sheet: Sheet) => setSheets((previous) => ({ ...previous, [name]: sheet }));
  const change = (key: string, value: string) => update({ values: { ...values, [key]: value } });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled || busy) return;
    setBusy(true);
    update({ values });
    try {
      const args: Record<string, unknown> = {};
      for (const [key, field] of fields) {
        const raw = values[key] ?? "";
        if (!raw && !tool.inputSchema.required.includes(key)) continue;
        if (field.type === "boolean") args[key] = raw === "true";
        else if (field.type === "string") args[key] = raw;
        else {
          const numeric = Number(raw);
          if (
            !raw ||
            !Number.isFinite(numeric) ||
            (field.type === "integer" && !Number.isSafeInteger(numeric))
          ) {
            throw new Error(t("nativeExtensions.invalidNumber", { name: key }));
          }
          args[key] = numeric;
        }
      }
      const result = await nativeExtensions.test(manifest.id, name, args, revision);
      const value = result.output;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        value.type === "error" &&
        "message" in value &&
        typeof value.message === "string" &&
        value.message
      ) {
        update({ values, error: value.message });
      } else update({ values, output: value });
    } catch (cause) {
      update({
        values,
        error: cause instanceof Error ? cause.message : t("nativeExtensions.failed"),
      });
    } finally {
      setBusy(false);
      requestAnimationFrame(() => outputRef.current?.scrollIntoView({ block: "nearest" }));
    }
  };

  const report = isReport(output) ? output : null;
  const text = typeof output === "string" ? output : JSON.stringify(output, null, 2);
  const copy = async () => {
    const content = report
      ? [
          report.title + " " + report.value,
          report.subtitle,
          ...[report.columns, ...report.rows].map((row) => row.join("\t")),
          report.note,
        ]
          .filter(Boolean)
          .join("\n")
      : text;
    try {
      await navigator.clipboard.writeText(content);
      toast.success(t("nativeExtensions.copiedResult"));
    } catch {
      toast.error(t("nativeExtensions.copyError"));
    }
  };

  return (
    <div className={`management-page__scroll-card ${s.app}`}>
      <div className={s.toolbar}>
        <PillTabs
          value={name}
          items={tabs}
          ariaLabel={t("nativeExtensions.tools")}
          onChange={(next) => {
            if (!busy) select(next);
          }}
        />
        <p className={s.caption}>{localize(tool.description)}</p>
      </div>
      <div
        role="tabpanel"
        aria-labelledby={`tool-${name}`}
        id="extension-panel"
        className={s.panel}
      >
        <form id="extension-test" key={name} className={s.columns} onSubmit={submit}>
          <section className={s.editor}>
            <div className={s.heading}>
              <h2>{view ? localize(view.inputLabel) : t("nativeExtensions.parameters")}</h2>
              {!!fields.length && (
                <div className={s.actions}>
                  {view && (
                    <button
                      type="button"
                      disabled={busy}
                      className="btn-subtle btn-sm"
                      onClick={() => update(initialSheet(tool))}
                    >
                      {t("nativeExtensions.insertExample")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-subtle btn-sm"
                    disabled={busy}
                    onClick={() => update({ values: {} })}
                  >
                    {t("nativeExtensions.clearFields")}
                  </button>
                </div>
              )}
            </div>
            {!fields.length && <p className={s.caption}>{t("nativeExtensions.noArgs")}</p>}
            {fields.map(([key, field]) => {
              const required = tool.inputSchema.required.includes(key);
              const value = values[key] ?? "";
              const label = required ? key : `${key} · ${t("nativeExtensions.optional")}`;
              const props = { value, required, name: key, disabled: busy };
              const hint = localize(field.description);
              if (view)
                return (
                  // biome-ignore lint/a11y/noLabelWithoutControl: preserve baseline form label
                  <label key={key} className={s.single}>
                    <TextArea
                      {...props}
                      rows={7}
                      aria-label={localize(view.inputLabel)}
                      spellCheck={false}
                      wrap={view.sample.includes("\t") ? "off" : "soft"}
                      onChange={(event) => change(key, event.target.value)}
                    />
                    <span className={s.caption}>{hint}</span>
                  </label>
                );
              return (
                <Field key={key} label={label} hint={hint}>
                  {field.type === "boolean" ? (
                    <Select
                      title={label}
                      value={value || (required ? "false" : "omit")}
                      disabled={busy}
                      onChange={(next) => change(key, next === "omit" ? "" : next)}
                    >
                      {!required && <Option value="omit">{t("nativeExtensions.omit")}</Option>}
                      <Option value="true">{t("nativeExtensions.yes")}</Option>
                      <Option value="false">{t("nativeExtensions.no")}</Option>
                    </Select>
                  ) : field.type === "string" ? (
                    <TextArea
                      {...props}
                      rows={4}
                      onChange={(event) => change(key, event.target.value)}
                    />
                  ) : (
                    <TextInput
                      {...props}
                      type="number"
                      step={field.type === "integer" ? 1 : "any"}
                      onChange={(event) => change(key, event.target.value)}
                    />
                  )}
                </Field>
              );
            })}
            <button type="submit" className={`btn-primary ${s.run}`} disabled={disabled || busy}>
              {busy ? t("nativeExtensions.running") : action}
            </button>
          </section>
          <section className={s.output} ref={outputRef} aria-live="polite">
            <div className={s.heading}>
              <h2>{t("nativeExtensions.result")}</h2>
              {text && (
                <button type="button" className="btn-subtle btn-sm" onClick={copy}>
                  {t("nativeExtensions.copyResult")}
                </button>
              )}
            </div>
            {error || output !== undefined ? (
              <div data-extension-result="" data-selectable-text="">
                {error ? (
                  <p role="alert" className={s.error}>
                    {error}
                  </p>
                ) : report ? (
                  <ReportView report={report} />
                ) : (
                  <pre className={s.code}>{text || t("nativeExtensions.emptyOutput")}</pre>
                )}
              </div>
            ) : (
              <p className={s.empty}>
                {busy
                  ? t("nativeExtensions.running")
                  : t("nativeExtensions.awaitResult", { action })}
              </p>
            )}
          </section>
        </form>
      </div>
    </div>
  );
}
