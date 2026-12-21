"use strict";
const { sameWindow } = require("./core/companion-intent");

// Local, fixed-size thumbnails from ScreenCaptureKit. No sample or raw
// coordinates are included in a model response or the operation trace.
const W = 144,
  H = 108;
const grid = (frame) => {
  if (typeof frame?.luma !== "string" || frame.luma.length !== (W * H * 4) / 3) return;
  const pixels = Buffer.from(frame.luma, "base64");
  if (pixels.length === W * H) return pixels;
};
function similarIdleImage(a, b) {
  if (a.data === b.data) return true;
  const first = grid(a),
    next = grid(b);
  if (!first || !next) return false;
  let count = 0;
  for (let i = 0; i < first.length; i++) {
    const diff = Math.abs(first[i] - next[i]);
    if (diff > 48 || (diff > 8 && ++count > 8)) return false;
  }
  return true;
}

// A changed JPEG or a different title does not prove scrolling. Compare
// displaced content *inside the same window*, in the requested direction.
// Insufficient texture, resize, other animations or ambiguous motion fail closed.
function scrolled(before, after, direction) {
  const a = grid(before),
    b = grid(after);
  if (
    !a ||
    !b ||
    !sameWindow(before.focus, after.focus) ||
    !before.frontBounds ||
    JSON.stringify(before.frontBounds) !== JSON.stringify(after.frontBounds) ||
    JSON.stringify(before.frame) !== JSON.stringify(after.frame)
  )
    return false;
  const [x, y, w, h] = before.frontBounds,
    [left, top, width, height] = before.frame;
  const l = Math.max(0, Math.ceil(((x - left) * W) / width)) + 1;
  const r = Math.min(W, Math.floor(((x + w - left) * W) / width)) - 1;
  const t = Math.max(0, Math.ceil(((y - top) * H) / height)) + 3;
  const d = Math.min(H, Math.floor(((y + h - top) * H) / height)) - 1;
  const horizontal = direction === "left" || direction === "right";
  const sign = direction === "up" || direction === "left" ? -1 : 1;
  const limit = Math.min(36, Math.floor((horizontal ? r - l : d - t) / 2));
  let wanted = 1,
    opposite = 1;
  for (let offset = -limit; offset <= limit; offset++) {
    if (!offset) continue;
    const dx = horizontal ? offset : 0,
      dy = horizontal ? 0 : offset;
    let changes = 0,
      error = 0,
      base = 0;
    for (let j = Math.max(t, t - dy); j < Math.min(d, d - dy); j++) {
      for (let i = Math.max(l, l - dx); i < Math.min(r, r - dx); i++) {
        const p = j * W + i,
          q = p + dy * W + dx;
        const diff = Math.abs(a[p] - b[p]);
        if (diff < 10 && Math.abs(a[q] - b[q]) < 10) continue;
        changes++;
        base += diff;
        error += Math.abs(a[q] - b[p]);
      }
    }
    if (changes < Math.max(60, (r - l) * (d - t) * 0.04) || base < changes * 9) continue;
    if (offset * sign > 0) wanted = Math.min(wanted, error / base);
    else opposite = Math.min(opposite, error / base);
  }
  return wanted < 0.53 && wanted + 0.14 < opposite;
}

module.exports = { similarIdleImage, scrolled };
