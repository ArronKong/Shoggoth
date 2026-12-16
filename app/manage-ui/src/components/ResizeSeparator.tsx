import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

export interface ResizeSeparatorProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "role" | "onChange"> {
  orientation: "horizontal" | "vertical";
  controls: string;
  label: string;
  min: number;
  max: number;
  value: number;
  valueText?: string;
  step?: number;
  coarseStep?: number;
  onChange: (nextValue: number) => void;
  onReset?: () => void;
  onDraggingChange?: (dragging: boolean) => void;
  /** Optional hook to read the exact starting size & CSS scale when pointer drag begins. */
  getDragStart?: () => { value: number; scale?: number } | null;
  /** Optional hook invoked when Escape cancels an active drag; defaults to restoring drag start value. */
  onCancelDrag?: (startValue: number) => void;
}

interface ActiveDrag {
  pointerId: number;
  startCoord: number;
  startValue: number;
  scale: number;
  handle: HTMLButtonElement;
}

export default function ResizeSeparator({
  orientation,
  controls,
  label,
  min,
  max,
  value,
  valueText,
  step = 16,
  coarseStep = 64,
  disabled = false,
  title,
  onChange,
  onReset,
  onDraggingChange,
  getDragStart,
  onCancelDrag,
  onClick,
  onDoubleClick,
  ...rest
}: ResizeSeparatorProps) {
  const drag = useRef<ActiveDrag | null>(null);

  const clamp = (next: number) => Math.round(Math.max(min, Math.min(max, next)));

  const releasePointer = () => {
    const active = drag.current;
    drag.current = null;
    if (active?.handle.hasPointerCapture(active.pointerId)) {
      active.handle.releasePointerCapture(active.pointerId);
    }
  };

  const finish = () => {
    const wasDragging = drag.current !== null;
    releasePointer();
    if (wasDragging) onDraggingChange?.(false);
  };

  useEffect(() => {
    const onBlur = () => finish();
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      releasePointer();
    };
  }, []);

  useEffect(() => {
    if (disabled) finish();
  }, [disabled]);

  const isHorizontal = orientation === "horizontal";

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointerId) return;
    const coord = isHorizontal ? event.clientY : event.clientX;
    onChange(clamp(active.startValue + (coord - active.startCoord) / active.scale));
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerId === drag.current?.pointerId) finish();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape" && drag.current) {
      event.preventDefault();
      const startValue = drag.current.startValue;
      finish();
      if (onCancelDrag) onCancelDrag(startValue);
      else onChange(clamp(startValue));
      return;
    }
    if (disabled || drag.current) return;

    if (event.key === "Enter" && onReset) {
      event.preventDefault();
      onReset();
      return;
    }

    const incKey = isHorizontal ? "ArrowDown" : "ArrowRight";
    const decKey = isHorizontal ? "ArrowUp" : "ArrowLeft";
    if (![incKey, decKey, "Home", "End"].includes(event.key)) return;

    event.preventDefault();
    const delta = event.shiftKey ? coarseStep : step;
    if (event.key === "Home") onChange(clamp(min));
    else if (event.key === "End") onChange(clamp(max));
    else if (event.key === incKey) onChange(clamp(value + delta));
    else onChange(clamp(value - delta));
  };

  return (
    <button
      type="button"
      role="separator"
      aria-orientation={orientation}
      aria-controls={controls}
      aria-label={label}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={valueText}
      title={title ?? label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.(event);
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        if (!disabled) onReset?.();
        onDoubleClick?.(event);
      }}
      onPointerDown={(event) => {
        if (disabled || drag.current || !event.isPrimary || event.button !== 0) return;
        const start = getDragStart ? getDragStart() : { value, scale: 1 };
        if (!start) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        drag.current = {
          pointerId: event.pointerId,
          startCoord: isHorizontal ? event.clientY : event.clientX,
          startValue: start.value,
          scale: start.scale || 1,
          handle: event.currentTarget,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        onDraggingChange?.(true);
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => {
        handlePointerMove(event);
        handlePointerEnd(event);
      }}
      onPointerCancel={handlePointerEnd}
      onLostPointerCapture={handlePointerEnd}
      onKeyDown={handleKeyDown}
      {...rest}
    />
  );
}
