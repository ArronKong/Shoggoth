// Front surface of a pool of liquid, under orthographic projection. The field stores
// squared height, so the circular silhouette and normal agree at grazing angles.
export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export function smooth(a: number, b: number, x: number) {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
const sq = (x: number) => x * x;
const gauss = (x: number, w: number) => Math.exp(-sq(x / w));
const gate = (x: number, a: number, b: number, c: number, d: number) => smooth(a, b, x) * smooth(d, c, x);

// The softbox, two curved strips and floor bounce from the Imprint studio, baked
// once into a normal lookup. A small amount of cool fill keeps tiny controls legible.
const size = 512;
let studio: Uint8ClampedArray;
function bake() {
  const map = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; ++i) {
    const nx = (i % size + .5) * 2 / size - 1;
    const ny = ((i >> 9) + .5) * 2 / size - 1;
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    const x = 2 * nx * nz, y = 2 * ny * nz, z = 2 * nz * nz - 1;
    const u = x + .29 * y, v = y - .18 * x * x + .035 * x;
    const b = v + .21 * z, pane = z - .094 * u + .07 * u * u;
    const edge = z + .68 - .24 * y - .09 * y * y, strip = z + .66 + .17 * y - .22 * y * y;
    const wing = .81 * x + .04 * y + .58 * z - .13 * y * y;
    const key = (.33 * smooth(.4, 1, b) + 2.7 * gauss(b - .87, .275)) * smooth(-.87, .1, z) * smooth(.91, -.5, u);
    const box = (1.4 * gate(pane, -.38, -.1, .17, .22) + 13 * gauss(pane - .132, .14) * smooth(.22, .14, pane))
      * smooth(.23, .72, v) * gate(u, -.91, -.72, .085, .155);
    const lip = gate(y, -.88, -.44, .66, .8) * smooth(.1, -.39, x) *
      (1.8 * gauss(edge + .075, .14) + 6 * gauss(edge, .033) + .42 * gauss(edge - .11, .27));
    const right = gate(y, -.68, -.48, .37, .69) * smooth(.11, .32, x) *
      (.63 * gauss(strip, .26) + 3.1 * gauss(strip + .035, .088) + 1.8 * gauss(strip, .044));
    const floor = .24 * gauss(y + .13 * x + .82, .215) * smooth(.55, -.69, z) + 1.6 * gauss(z + .91, .07) * smooth(-.07, -.37, y);
    const flag = gate(y, -.81, -.60, .14, .43) * smooth(-.4, .04, x) * (.86 * gauss(wing - .164, .05) + 1.9 * gauss(wing - .157, .021));
    const glint = gauss(v - .39, .065) * gauss(u + .784, .15) * smooth(.08, .46, z) * 12
      + 1.48 * gauss(y - .59 + .17 * x, .09) * gauss(x + .47, .24) * smooth(.26, .69, z);
    const env = key + box + lip + right + floor + flag + glint;
    const fill = .017 * smooth(.32, 1, ny - .19 * nx) + .36 * gauss(u - .52, .28) * gauss(y - .63, .27) * smooth(.05, .45, z)
      + .32 * Math.pow(clamp(-x * .656 + y * .72 - z * .2), 4) + .013 * smooth(.22, .95, -ny);
    const F = .056 + .944 * Math.pow(1 - nz, 5);
    for (let ch = 0; ch < 3; ch++) {
      const L = (env * (.97 + ch * .045) + fill * (.74 + ch * .18)) * F;
      // Roll off bright reflections smoothly while keeping the black base and rim shading.
      map[i * 4 + ch] = 7 + ch * 2 + 9 * sq(1 - nz) + 214 * Math.sqrt(L / (.63 + L));
    }
  }
  return map;
}

export type Point = { x: number, y: number, r: number };
export class Ink {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly img: ImageData;
  private readonly field: Float32Array;
  private readonly w: number;
  private readonly h: number;
  margin = 0;
  flat = false;
  shift = 0;
  ripple = 0;
  constructor(canvas: HTMLCanvasElement, width: number, height: number, private readonly scale: number) {
    studio ??= bake();
    canvas.width = this.w = Math.round(width * scale);
    canvas.height = this.h = Math.round(height * scale);
    this.ctx = canvas.getContext("2d")!;
    this.img = this.ctx.createImageData(this.w, this.h);
    this.field = new Float32Array(this.w * this.h);
  }
  clear(flat: boolean) {
    this.field.fill(-1e6);
    this.flat = flat;
    this.shift = this.ripple = 0;
  }
  ball(x: number, y: number, r: number, soften = 0) {
    this.rod(x, y, x, y, r, r, soften);
  }
  // Envelope of spheres along a line segment, with a soft union at contact.
  rod(ax: number, ay: number, bx: number, by: number, ar: number, br = ar, soften = 0) {
    if (Math.max(ar, br) < .08) return;
    const { w, h, field: f, scale: s } = this;
    ax *= s; ay *= s; bx *= s; by *= s; ar *= s; br *= s;
    const dx = bx - ax, dy = by - ay, dr = br - ar;
    const denom = dx * dx + dy * dy - dr * dr, inv = denom > 0 ? 1 / denom : 0;
    const k = sq(soften * s), pad = Math.max(3 + Math.sqrt(k), this.margin * s);
    const x0 = Math.max(0, Math.floor(Math.min(ax - ar, bx - br) - pad)), x1 = Math.min(w, Math.ceil(Math.max(ax + ar, bx + br) + pad));
    const y0 = Math.max(0, Math.floor(Math.min(ay - ar, by - br) - pad)), y1 = Math.min(h, Math.ceil(Math.max(ay + ar, by + br) + pad));
    for (let y = y0; y < y1; y++) {
      const v = y + .5 - ay;
      for (let x = x0, i = y * w + x0; x < x1; x++, i++) {
        const u = x + .5 - ax;
        const t = inv ? clamp((u * dx + v * dy + ar * dr) * inv) : +(br > ar);
        const a = sq(ar + dr * t) - sq(u - dx * t) - sq(v - dy * t), b = f[i];
        const gap = Math.abs(a - b);
        f[i] = Math.max(a, b) + (gap < k ? .25 * sq(k - gap) / k : 0);
      }
    }
  }
  // A single swept surface from rest to maximum stretch. A quartic waist
  // meets both round ends with zero slope and never pinches off. Softening
  // the absolute distance also keeps the shape smooth on a quick reversal.
  pill(head: number, tail: number, cy: number, restHalf: number, radius: number) {
    const { w, h, field, scale: s } = this;
    const dx = head - tail;
    const scale = radius / 20;
    const stretch = Math.hypot(dx, 6 * scale) - 6 * scale;
    const tension = stretch * stretch / (stretch * stretch + sq(28 * scale));
    const cx = (head + tail) * .5 * s, middle = cy * s;
    const half = (restHalf + stretch * .5) * s;
    const cap = (radius - 1.35 * scale * tension) * s, dip = 9.3 * scale * tension * s;
    const x0 = Math.max(0, Math.floor(cx - half - cap - 3)), x1 = Math.min(w, Math.ceil(cx + half + cap + 3));
    const y0 = Math.max(0, Math.floor(middle - cap - 3)), y1 = Math.min(h, Math.ceil(middle + cap + 3));
    for (let x = x0; x < x1; x++) {
      const d = Math.abs(x + .5 - cx);
      const falloff = Math.max(0, 1 - sq(d / half));
      const height = sq(cap - dip * sq(falloff)) - sq(Math.max(0, d - half));
      for (let y = y0, i = y0 * w + x; y < y1; y++, i += w)field[i] = height - sq(y + .5 - middle);
    }
  }
  // Revolve the original logo's diagonal shoulders. Neck is a fraction of a
  // lobe's radius (28.682 / 119.388 at rest). A thinning waist can pinch off.
  bond(a: Point, b: Point, neck = .24024, split = 0, wave = 0) {
    const { w, h, field: f, scale: s } = this;
    const ax = a.x * s, ay = a.y * s, bx = b.x * s, by = b.y * s, ar = a.r * s, br = b.r * s;
    const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
    const small = Math.min(ar, br);
    if (length < .74 * (ar + br) || small < 1 || split >= 1) {
      this.ball(a.x, a.y, a.r, .4 * a.r); this.ball(b.x, b.y, b.r, .4 * b.r);
      return;
    }
    const ux = dx / length, uy = dy / length, mid = length * ar / (ar + br);
    const pad = Math.max(ar, br) + 4;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - pad)), x1 = Math.min(w, Math.ceil(Math.max(ax, bx) + pad));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - pad)), y1 = Math.min(h, Math.ceil(Math.max(ay, by) + pad));
    // Tabulate a radial profile at half-pixel intervals along the axis.
    const profile = new Float32Array(Math.ceil(length * 2) + 2);
    for (let j = 0; j < profile.length; j++) {
      const t = j * .5, left = t < mid, d = left ? t : length - t, r = left ? ar : br;
      const ball = r * r - d * d;
      const spanToMid = left ? mid : length - mid;
      const tangent = Math.min(.707107 * r, .69 * spanToMid);
      const cut = spanToMid - split * Math.max(0, spanToMid - r * .93);
      const span = Math.max(1, cut * .855 - tangent);
      if (d < tangent || d > cut) { profile[j] = ball; continue; }
      const start = Math.sqrt(r * r - tangent * tangent);
      const end = small * neck * (1 - split);
      const u = clamp((d - tangent) / span), v = 1 - u;
      const curve = mix(start, end, u * u * (3 - 2 * u)) - Math.min(tangent / start * span, 2.7 * (start - end)) * u * v * v;
      const radius = curve * (1 + wave * smooth(0, .75, u) * gauss((t - mid) / mid, .42));
      const cap = split > 0 ? smooth(0, Math.min(.18 * r, split * mid), cut - d) : 1;
      profile[j] = Math.max(ball, radius * radius * cap);
    }
    for (let y = y0; y < y1; y++) {
      const v = y + .5 - ay;
      for (let x = x0, i = y * w + x0; x < x1; x++, i++) {
        const u = x + .5 - ax, t = u * ux + v * uy, off = u * uy - v * ux;
        const j = (t * 2) | 0;
        const h2 = t <= 0 ? ar * ar - t * t : t >= length ? br * br - sq(t - length) : mix(profile[j], profile[j + 1], t * 2 - j);
        f[i] = Math.max(f[i], h2 - off * off);
      }
    }
  }
  paint() {
    const { w, h, img, field: f, flat, shift, ripple } = this, p = img.data;
    for (let i = 0, idx = 0; i < f.length; i++, idx += 4) {
      const z2 = f[i];
      if (z2 < -Math.max(w, h)) { p[idx + 3] = 0; continue; }
      const x = i % w, y = (i / w) | 0;
      const dx = (f[i - 1] - f[i + 1]) * .25, dy = (f[i + w] - f[i - w]) * .25;
      // The box around each primitive has at least 3 px of extra field. A
      // discontinuity at its outer border is never part of the silhouette.
      if (z2 < 0 && Math.max(f[i - 1], f[i + 1], f[i + w], f[i - w]) < 0) { p[idx + 3] = 0; continue; }
      const r2 = dx * dx + dy * dy;
      const alpha = clamp(.5 + .5 * z2 / Math.sqrt(Math.max(.01, r2)));
      if (!alpha || !x || !y || x === w - 1 || y === h - 1) { p[idx + 3] = 0; continue; }
      p[idx + 3] = 255 * alpha;
      if (flat) { p[idx] = p[idx + 1] = p[idx + 2] = 0; continue; }
      const len = 1 / Math.sqrt(r2 + Math.max(.00001, z2)), z = Math.sqrt(Math.max(0, z2)) * len;
      const tx = dx * len + z * shift, ty = dy * len + z * ripple;
      const j = ((clamp((tx + 1) * 256, 0, 511) | 0) + ((clamp((ty + 1) * 256, 0, 511) | 0) << 9)) * 4;
      p[idx] = studio[j]; p[idx + 1] = studio[j + 1]; p[idx + 2] = studio[j + 2];
    }
    this.ctx.putImageData(img, 0, 0);
  }
}
