import React, { useCallback, useRef } from "react";
import { Select as BaseSelect } from "@base-ui/react/select";
import type { SelectOption } from "../types";

interface SelectMenuProps<T extends string> {
  label: string;
  options: readonly SelectOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
}

export function SelectMenu<T extends string>({
  label,
  options,
  value,
  onChange,
  placeholder,
  disabled,
  compact = false,
}: SelectMenuProps<T>): React.JSX.Element {
  const pageRoot = useRef<HTMLElement | null>(null);
  const registerTrigger = useCallback((trigger: HTMLButtonElement | null) => {
    pageRoot.current = trigger?.closest<HTMLElement>(".spk-root") ?? null;
  }, []);

  return (
    <BaseSelect.Root<T>
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
      modal={false}
      disabled={disabled || options.length === 0}
    >
      <BaseSelect.Trigger
        ref={registerTrigger}
        className={`spk-select${compact ? " spk-select--compact" : ""}`}
        aria-label={label}
      >
        <BaseSelect.Value className="spk-select-value" placeholder={placeholder} />
        <BaseSelect.Icon className="spk-select-icon" aria-hidden="true">
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <path d="m4.5 6 3.5 3.5L11.5 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal container={pageRoot}>
        <BaseSelect.Positioner
          className="spk-select-positioner"
          align={compact ? "end" : "start"}
          sideOffset={6}
          alignItemWithTrigger={false}
        >
          <BaseSelect.Popup
            className={`spk-select-popup${compact ? " spk-select-popup--compact" : ""}`}
          >
            {compact ? <div className="spk-select-heading">{label}</div> : null}
            <BaseSelect.List className="spk-select-list">
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  className="spk-select-item"
                >
                  <BaseSelect.ItemText>{option.label}</BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator className="spk-select-check" aria-hidden="true">
                    <svg
                      aria-hidden="true"
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path d="m3.5 8 3 3 6-6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
