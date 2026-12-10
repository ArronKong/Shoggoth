/** Reveal an edge selection without moving a tab that's comfortably in view. */
export function centerTabAtEdge(row: HTMLElement, tab: HTMLElement, animate: boolean) {
  if (row.scrollWidth <= row.clientWidth) return;
  // Both tab tracks start at the scroll origin. Use layout pixels even in a scaled popover.
  const visibleLeft = tab.offsetLeft - row.scrollLeft;
  const edgeInset = 24;
  const nearEdge =
    visibleLeft < edgeInset || visibleLeft + tab.offsetWidth > row.clientWidth - edgeInset;
  const centeredLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  const smooth =
    nearEdge && animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // An interior selection also stops a preceding smooth scroll.
  row.scrollTo({
    left: nearEdge ? centeredLeft : row.scrollLeft,
    behavior: smooth ? "smooth" : "instant",
  });
}
