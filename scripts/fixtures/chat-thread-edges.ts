// The content mask and all six backdrop filters must agree at each edge.
export function checkThreadEdges(thread: HTMLElement, top: number, bottom: number) {
  const blur = thread.nextElementSibling;
  if (!blur?.matches(".chat-thread-blur")) throw Error("Missing thread blur");
  const style = getComputedStyle(thread);
  for (const [index, edge] of ["top", "bottom"].entries()) {
    const expected = index === 0 ? top : bottom;
    const layers = Array.from(blur.children[index].children);
    const values = [
      parseFloat(style.getPropertyValue(`--chat-${edge}-strength`)),
      ...layers.map((layer) => parseFloat(getComputedStyle(layer).opacity)),
    ];
    // Allow subpixel rounding on the ramp, but require a fully clear boundary.
    if (
      layers.length !== 6 ||
      !values.every((value) => (expected === 0 ? value === 0 : Math.abs(value - expected) < 0.04))
    ) {
      throw Error(`${edge} edge at ${thread.scrollTop}px: expected ${expected}, got ${values}`);
    }
  }
}
