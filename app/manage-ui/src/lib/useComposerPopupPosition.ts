import { useContext, useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";
import { ChatPopupContainerContext } from "../components/ChatPopupContainerContext";

/** Align composer menus with the input frame rather than the toolbar padding. */
export function useComposerPopupPosition(
  open: boolean,
  rootRef: RefObject<HTMLElement>,
  popupRef: RefObject<HTMLElement>,
) {
  const [style, setStyle] = useState<CSSProperties | undefined>();
  useLayoutEffect(() => {
    if (!open) {
      setStyle(undefined);
      return;
    }
    const composer = rootRef.current?.closest<HTMLElement>("[data-chat-composer]");
    if (!composer) {
      setStyle(undefined);
      return;
    }
    const position = () => {
      const popup = popupRef.current;
      if (!popup) return;
      const left = parseFloat(window.getComputedStyle(popup).left) || 0;
      setStyle({
        left: left + composer.getBoundingClientRect().left - popup.getBoundingClientRect().left,
      });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(composer);
    if (rootRef.current) observer.observe(rootRef.current);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [open, rootRef, popupRef]);
  return style;
}

/** Permission and effort menus share the same anchor in the window or reader. */
export function useComposerMenuPortal(
  open: boolean,
  trigger: RefObject<HTMLElement>,
  preferredWidth: number,
) {
  const host = useContext(ChatPopupContainerContext);
  const [placement, setPlacement] = useState<CSSProperties>();
  // Keep the portal out of the reader's flex layout even on its first render.
  // Otherwise its height pushes the trigger up before we measure it.
  const popupStyle: CSSProperties = { position: host ? "absolute" : "fixed", ...placement };
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const bounds = host?.getBoundingClientRect();
      const width = Math.min(preferredWidth, (bounds?.width ?? window.innerWidth) - 36);
      const left = rect.left - (bounds?.left ?? 0);
      setPlacement({
        left: Math.max(18, Math.min(left, (bounds?.width ?? window.innerWidth) - width - 18)),
        bottom: Math.max(18, (bounds?.bottom ?? window.innerHeight) - rect.top + 8),
        maxHeight: Math.max(0, rect.top - (bounds?.top ?? 0) - 26),
        width,
      });
    };
    position();
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [open, trigger, preferredWidth, host]);
  return { popupStyle, host };
}
