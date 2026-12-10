import React, { useContext, useEffect, useState } from "react";
import { SectionLayoutContext, useGrokTheme } from "../theme";
import { SelectMenu } from "./SelectMenu";
import type {
  BackToTopProps,
  ButtonProps,
  CheckboxProps,
  ConfirmButtonProps,
  ConfirmProps,
  FloatingProps,
  GridProps,
  InputProps,
  SegmentedOption,
  SegmentedProps,
  SelectOption,
  SelectProps,
  StepperProps,
  ToggleProps,
} from "../types";

export function Grid({
  columns = 2,
  joined = false,
  plain = false,
  children,
}: GridProps): React.JSX.Element | null {
  const layout = useContext(SectionLayoutContext);
  const items = React.Children.toArray(children);
  if (items.length === 0) return null;

  const cols = Math.min(Math.max(columns, 1), 7);
  const cls = ["spk-grid", joined ? "spk-grid--joined" : "", plain ? "spk-grid--plain" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <SectionLayoutContext.Provider value={{ ...layout, inGrid: true }}>
      <div className={cls} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {items.map((child, idx) => (
          <div key={idx} className="spk-grid-cell">
            {child}
          </div>
        ))}
      </div>
    </SectionLayoutContext.Provider>
  );
}

export function Segmented<T extends string = string>({
  options,
  value,
  onChange,
}: SegmentedProps<T>): React.JSX.Element {
  const normalized: SegmentedOption<T>[] = options.map((opt) =>
    typeof opt === "string" ? { value: opt as T, label: opt } : opt,
  );
  return (
    <div className="spk-segmented" role="tablist">
      {normalized.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            className={`spk-segmented-btn${active ? " spk-segmented-btn--active" : ""}`}
            onClick={() => onChange(opt.value)}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined ? (
              <span className="spk-segmented-count">{opt.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function Button({
  label,
  onClick,
  variant = "quiet",
  disabled = false,
  icon,
}: ButtonProps): React.JSX.Element | null {
  if (!label || !label.trim()) return null;
  return (
    <button
      type="button"
      className={`spk-btn spk-btn--${variant}`}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onClick();
      }}
    >
      {icon === "refresh" ? (
        <svg
          aria-hidden="true"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        >
          <path
            d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7M13.5 2.8v2.7h-2.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
      <span>{label}</span>
    </button>
  );
}

export function Input({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
}: InputProps): React.JSX.Element {
  return (
    <label className="spk-field">
      {label ? <span className="spk-field-label">{label}</span> : null}
      <input
        className="spk-input"
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

export function Select<T extends string = string>({
  label,
  options,
  value,
  onChange,
  placeholder,
  disabled = false,
}: SelectProps<T>): React.JSX.Element {
  const normalized: SelectOption<T>[] = options.map((opt) =>
    typeof opt === "string" ? { value: opt as T, label: opt } : opt,
  );
  const selectedValue =
    normalized.find((option) => option.value === value)?.value ??
    (placeholder ? null : (normalized[0]?.value ?? null));
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: preserve baseline label markup
    <label className="spk-field">
      {label ? <span className="spk-field-label">{label}</span> : null}
      <SelectMenu
        label={label || placeholder || "选项"}
        options={normalized}
        value={selectedValue}
        placeholder={placeholder}
        disabled={disabled}
        onChange={onChange}
      />
    </label>
  );
}

export function Toggle({
  label,
  value,
  onChange,
  disabled = false,
}: ToggleProps): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      disabled={disabled}
      className="spk-toggle"
      onClick={() => {
        if (!disabled) onChange(!value);
      }}
    >
      <span className={`spk-toggle-track${value ? " spk-toggle-track--on" : ""}`}>
        <span className="spk-toggle-knob" />
      </span>
      {label ? <span>{label}</span> : null}
    </button>
  );
}

export function Checkbox({ label, value, disabled = false }: CheckboxProps): React.JSX.Element {
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: preserve baseline interactive markup
    // biome-ignore lint/a11y/useSemanticElements: preserve baseline DOM element structure
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 9,
        opacity: disabled ? 0.45 : 1,
        fontSize: 14.5,
        lineHeight: "22px",
      }}
      role="checkbox"
      aria-checked={value}
      aria-readonly="true"
    >
      <span className={`spk-check-box${value ? " spk-check-box--done" : ""}`}>
        {value ? (
          <svg
            aria-hidden="true"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M2.5 6.2L5 8.7L9.5 3.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : null}
      </span>
      {label ? <span>{label}</span> : null}
    </div>
  );
}

export function Stepper({
  step,
  count,
  onChange,
  noun = "Step",
}: StepperProps): React.JSX.Element | null {
  if (!Number.isFinite(count) || count < 1) return null;
  const clamped = Math.min(Math.max(1, Math.round(step)), count);
  return (
    <div className="spk-stepper">
      <span className="spk-stepper-label">
        {noun} {clamped} / {count}
      </span>
      <div className="spk-stepper-btns">
        <button
          type="button"
          className="spk-stepper-btn"
          aria-label="上一步"
          disabled={clamped <= 1}
          onClick={() => onChange(Math.max(1, clamped - 1))}
        >
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
          >
            <path d="M10 3.5L5.5 8L10 12.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          type="button"
          className="spk-stepper-btn"
          aria-label="下一步"
          disabled={clamped >= count}
          onClick={() => onChange(Math.min(count, clamped + 1))}
        >
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
          >
            <path d="M6 3.5L10.5 8L6 12.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

export function Confirm({
  open,
  onClose,
  title,
  description,
  details,
  intent = "primary",
  confirmLabel,
  cancelLabel = "Cancel",
  secondary,
  dontAskAgain,
  onConfirm,
  failedText,
  presentation = "inline",
}: ConfirmProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) {
      setBusy(false);
      setFailed(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || presentation !== "dialog") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, presentation, busy, onClose]);

  if (!open) return null;

  const runAction = async (fn: () => void | Promise<unknown>) => {
    setBusy(true);
    setFailed(false);
    try {
      await fn();
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const confirmBtnClass =
    intent === "destructive"
      ? "spk-btn spk-btn--danger"
      : intent === "neutral"
        ? "spk-btn spk-btn--quiet"
        : "spk-btn spk-btn--primary";

  const content = (
    <>
      <h4 className="spk-confirm-title">{title}</h4>
      {description ? <p className="spk-confirm-desc">{description}</p> : null}
      {details && details.length > 0 ? (
        <div
          style={{
            borderTop: `1px solid ${theme.border.subtle}`,
            paddingTop: 8,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {details.map((d, i) => (
            <div
              key={i}
              style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 13 }}
            >
              <span style={{ color: theme.text.secondary }}>{d.label}</span>
              <span style={{ color: theme.text.primary, fontWeight: 500 }}>{d.value}</span>
            </div>
          ))}
        </div>
      ) : null}
      {dontAskAgain && intent !== "destructive" ? (
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            fontSize: 13,
            color: theme.text.secondary,
            cursor: "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={dontAskAgain.checked}
            onChange={(e) => dontAskAgain.onChange(e.target.checked)}
          />
          <span>{dontAskAgain.label || "Don't ask again"}</span>
        </label>
      ) : null}
      {failed ? (
        <div style={{ fontSize: 13, color: theme.text.danger }}>
          {failedText || "操作未能完成，请重试。"}
        </div>
      ) : null}
      <div className="spk-confirm-actions">
        <button type="button" className="spk-btn spk-btn--quiet" disabled={busy} onClick={onClose}>
          {cancelLabel}
        </button>
        {secondary ? (
          <button
            type="button"
            className="spk-btn spk-btn--quiet"
            disabled={busy}
            onClick={() => void runAction(secondary.onSelect)}
          >
            {secondary.label}
          </button>
        ) : null}
        <button
          type="button"
          className={confirmBtnClass}
          disabled={busy}
          onClick={() => void runAction(onConfirm)}
        >
          {busy ? "…" : confirmLabel}
        </button>
      </div>
    </>
  );

  if (presentation === "dialog") {
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: preserve baseline click handler
      <div
        className="spk-confirm-backdrop"
        role="dialog"
        aria-modal="true"
        onClick={(e) => {
          if (e.target === e.currentTarget && !busy) onClose();
        }}
      >
        <div className="spk-confirm-dialog">{content}</div>
      </div>
    );
  }

  return <div className="spk-confirm-inline">{content}</div>;
}

export function ConfirmButton({
  label,
  title,
  confirmLabel,
  status,
  doneText,
  description,
  details,
  intent = "primary",
  cancelLabel,
  secondary,
  dontAskAgain,
  onConfirm,
  failedText,
  presentation = "inline",
}: ConfirmButtonProps): React.JSX.Element | null {
  const theme = useGrokTheme();
  const [open, setOpen] = useState(false);
  if (!label || !label.trim()) return null;

  if (status === "done") {
    return (
      <span style={{ fontSize: 13.5, color: theme.text.success, fontWeight: 500 }}>
        ✓ {doneText || label}
      </span>
    );
  }

  if (open && presentation === "inline") {
    return (
      <Confirm
        open
        onClose={() => setOpen(false)}
        title={title || `${label}?`}
        description={description}
        details={details}
        intent={intent}
        confirmLabel={confirmLabel || label}
        cancelLabel={cancelLabel}
        secondary={secondary}
        dontAskAgain={dontAskAgain}
        onConfirm={onConfirm}
        failedText={failedText}
        presentation="inline"
      />
    );
  }

  return (
    <>
      <Button
        label={status === "working" ? `${label}…` : label}
        variant={intent === "primary" ? "primary" : "quiet"}
        disabled={status === "working"}
        onClick={() => {
          if (dontAskAgain?.checked && intent !== "destructive") {
            void onConfirm();
          } else {
            setOpen(true);
          }
        }}
      />
      {open && presentation === "dialog" ? (
        <Confirm
          open
          onClose={() => setOpen(false)}
          title={title || `${label}?`}
          description={description}
          details={details}
          intent={intent}
          confirmLabel={confirmLabel || label}
          cancelLabel={cancelLabel}
          secondary={secondary}
          dontAskAgain={dontAskAgain}
          onConfirm={onConfirm}
          failedText={failedText}
          presentation="dialog"
        />
      ) : null}
    </>
  );
}

export function Floating({
  edge = "bottom",
  align = "end",
  bar = false,
  children,
}: FloatingProps): React.JSX.Element {
  const justify = align === "start" ? "flex-start" : align === "center" ? "center" : "flex-end";
  return (
    <div className={`spk-floating spk-floating--${edge}`} style={{ justifyContent: justify }}>
      <div className={`spk-floating-inner${bar ? " spk-floating-inner--bar" : ""}`}>{children}</div>
    </div>
  );
}

export function BackToTop({ label = "Back to top" }: BackToTopProps): React.JSX.Element | null {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const check = () => {
      setVisible(window.scrollY > 240);
    };
    check();
    window.addEventListener("scroll", check, { passive: true });
    return () => window.removeEventListener("scroll", check);
  }, []);

  if (!visible) return null;

  return (
    <button
      type="button"
      className="spk-btn spk-btn--quiet"
      data-spk-back-to-top=""
      style={{
        boxShadow: "0 4px 16px rgba(0, 0, 0, 0.12)",
        background: "var(--spk-bg-elevated)",
      }}
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
    >
      <svg
        aria-hidden="true"
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <path d="M8 13V3.5M4 7.5L8 3.5L12 7.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>{label}</span>
    </button>
  );
}
