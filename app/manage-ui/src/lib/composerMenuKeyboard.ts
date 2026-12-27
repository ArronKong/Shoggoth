import type { KeyboardEvent } from "react";

// Move focus only. Enter and Space still use the button's native activation.
export function navigateComposerMenu(event: KeyboardEvent<HTMLDivElement>) {
  const { key, nativeEvent, currentTarget } = event;
  if (event.defaultPrevented || nativeEvent.isComposing || nativeEvent.keyCode === 229
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
  const target = event.target as HTMLElement;
  const search = currentTarget.querySelector<HTMLInputElement>("input.model-menu__search");
  if (target === search && search.value && (key === "Home" || key === "End")) return;
  const items = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>(
    'button:is([role="option"], [role="menuitemradio"]):enabled:not([aria-disabled="true"])',
  ));
  const index = items.findIndex(item => item === target);
  if (!items.length || (index < 0 && target !== search)) return; // Leave the provider tabs alone.
  event.preventDefault();
  event.stopPropagation();
  if (key === "ArrowUp" && index === 0 && search) {
    search.focus({ preventScroll: true });
    return;
  }
  const next = key === "Home" ? 0 : key === "End" ? items.length - 1
    : key === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
  const item = items[next];
  item.focus({ preventScroll: true });
  // Only scroll the options, even when the menu is mounted inside a dialog.
  const list = item.closest<HTMLElement>(".model-menu__list") ?? currentTarget;
  const bounds = list.getBoundingClientRect();
  const rect = item.getBoundingClientRect();
  if (rect.top < bounds.top) list.scrollTop += rect.top - bounds.top;
  else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom;
}
