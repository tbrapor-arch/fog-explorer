// "Plus grand réseau": the biggest uninterrupted piece of explored ground.
// Explored pixels (~6 m) are joined when they are at most `gap` pixels apart (default 2 ≈ 12 m),
// so small GPS dropouts don't split a walk. Then the two points of that piece that are the
// farthest apart as the crow flies (convex hull + exhaustive check on the hull). The 30 biggest
// pieces are measured and the list is ranked by that distance.
// The pieces themselves (components) are shared with enclosed.js ("Ma plus grosse aire entourée").
import { WORLD, FogMap } from './fog.js';
import { distM } from './streets.js';

export const toLonLat = (x, y) => [x / WORLD * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y / WORLD))) * 180 / Math.PI];

function hull(pts) { // pts: [[x,y]] sorted unique; Andrew's monotone chain
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// Explored pixels grouped into pieces: pixels at most `gap` apart share a piece.
// Shared with enclosed.js. xs/ys: pixel coords, root[i]: piece of pixel i, size: root -> pixels.
const POP = new Uint8Array(256).map((_, v) => { let c = 0; for (; v; v &= v - 1) c++; return c; });
export function components(fog, gap = 2) {
  // 1. list explored pixels, block by block; rowAt[bi * 64 + y] = index of the first pixel of that row
  const n = fog.countPixels(), xs = new Int32Array(n), ys = new Int32Array(n);
  let cursor = 0;
  const bIdx = new Map(), bmps = [], rowAt = new Int32Array(fog.blocks.size * 64);
  for (const [key, b] of fog.blocks) {
    const bx = Math.floor(key / 65536) * 64, by = (key % 65536) * 64, bi = bmps.length;
    bIdx.set(key, bi); bmps.push(b);
    for (let y = 0; y < 64; y++) {
      rowAt[bi * 64 + y] = cursor;
      for (let xb = 0; xb < 8; xb++) {
        const v = b[y * 8 + xb]; if (!v) continue;
        for (let bit = 0; bit < 8; bit++) if (v & (0x80 >> bit)) { xs[cursor] = bx + xb * 8 + bit; ys[cursor++] = by + y; }
      }
    }
  }
  // index of pixel (x, y), or -1: block lookup (cached) + bits counted before it in its row
  let lastK = -1, lastB = -1;
  const at = (x, y) => {
    const k = (x >> 6) * 65536 + (y >> 6);
    if (k !== lastK) { lastK = k; const bi = bIdx.get(k); lastB = bi === undefined ? -1 : bi; }
    if (lastB < 0) return -1;
    const b = bmps[lastB], lx = x & 63, ly = y & 63, o = ly * 8, v = b[o + (lx >> 3)];
    if (!(v & (0x80 >> (lx & 7)))) return -1;
    let c = rowAt[lastB * 64 + ly] + POP[v >> (8 - (lx & 7))];
    for (let xb = 0; xb < lx >> 3; xb++) c += POP[b[o + xb]];
    return c;
  };
  // 2. union-find over neighbours within `gap`
  const parent = new Int32Array(n); for (let i = 0; i < n; i++) parent[i] = i;
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i];
    for (let dy = 0; dy <= gap; dy++) for (let dx = -gap; dx <= gap; dx++) {
      if (dy === 0 && dx <= 0) continue;
      const j = at(x + dx, y + dy);
      if (j < 0) continue;
      const a = find(i), b = find(j); if (a !== b) parent[a] = b;
    }
  }
  // 3. sizes
  const root = parent, size = new Map();
  for (let i = 0; i < n; i++) { const r = root[i] = find(i); size.set(r, (size.get(r) || 0) + 1); }
  return { n, gap, xs, ys, root, size };
}

// the pixels of the given pieces grouped together (counting sort): piece s = order[start[s] … start[s + 1] − 1]
export function byPiece({ n, root }, roots) {
  const slot = new Map(roots.map((r, s) => [r, s])), start = new Int32Array(roots.length + 1);
  const sz = new Int32Array(roots.length);
  for (let i = 0; i < n; i++) { const s = slot.get(root[i]); if (s !== undefined) sz[s]++; }
  for (let s = 0; s < roots.length; s++) start[s + 1] = start[s] + sz[s];
  const order = new Int32Array(start[roots.length]), at = start.slice(0, roots.length);
  for (let i = 0; i < n; i++) { const s = slot.get(root[i]); if (s !== undefined) order[at[s]++] = i; }
  return { order, start };
}

// a few points of a piece, to tell where it lies (inside Île-de-France or not): every k-th pixel + extra points
export function samplePts(xs, ys, idx, extra = [], max = 120) {
  const out = extra.map(([x, y]) => toLonLat(x + .5, y + .5)), k = Math.max(1, Math.floor(idx.length / max));
  for (let j = 0; j < idx.length; j += k) out.push(toLonLat(xs[idx[j]] + .5, ys[idx[j]] + .5));
  return out;
}

// The `cand` biggest pieces (by pixels) are measured; the `top` that reach the farthest are returned,
// farthest first (the list shows that distance, so it is also what ranks it).
export function largestNetworks(fog, { gap = 2, top = 5, cand = 30, comps = components(fog, gap) } = {}) {
  const { n, xs, ys, size } = comps;
  const roots = [...size.entries()].sort((a, b) => b[1] - a[1]).slice(0, cand);
  const { order, start } = byPiece(comps, roots.map(r => r[0]));
  // 4. for each big piece: farthest pair (hull of its pixels); then its pixels to draw it, for the top ones only
  const out = roots.map(([, count], s) => {
    const idx = order.subarray(start[s], start[s + 1]), pts = [];
    // Only the two extremes of a row can be vertices of the convex hull.
    // Avoid allocating and sorting a pair of numbers for every explored pixel.
    const rows = new Map();
    for (const i of idx) {
      const x = xs[i], y = ys[i], ends = rows.get(y);
      if (!ends) rows.set(y, [x, x]);
      else if (x < ends[0]) ends[0] = x;
      else if (x > ends[1]) ends[1] = x;
    }
    for (const [y, [left, right]] of rows) {
      pts.push([left, y]);
      if (right !== left) pts.push([right, y]);
    }
    const h = pts.length > 1 ? hull(pts) : pts; // a lone pixel has no hull
    let best = 0, pa = h[0], pb = h[0];
    for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) {
      const d = (h[i][0] - h[j][0]) ** 2 + (h[i][1] - h[j][1]) ** 2;
      if (d > best) { best = d; pa = h[i]; pb = h[j]; }
    }
    const a = toLonLat(pa[0] + .5, pa[1] + .5), b = toLonLat(pb[0] + .5, pb[1] + .5);
    const hs = h.length > 60 ? h.filter((_, j) => j % Math.ceil(h.length / 60) === 0) : h;
    return { pixels: count, share: count / n, a, b, dist: distM(a[0], a[1], b[0], b[1]), idx, sample: samplePts(xs, ys, idx, [pa, pb, ...hs]) };
  }).sort((p, q) => q.dist - p.dist || q.pixels - p.pixels).slice(0, top);
  for (const c of out) {
    const map = new FogMap();
    for (const i of c.idx) {
      const k = (xs[i] >> 6) * 65536 + (ys[i] >> 6);
      let b = map.blocks.get(k); if (!b) map.blocks.set(k, b = new Uint8Array(512));
      const lx = xs[i] & 63, ly = ys[i] & 63; b[ly * 8 + (lx >> 3)] |= 0x80 >> (lx & 7);
    }
    c.map = map; delete c.idx;
  }
  return { total: n, pieces: size.size, comps: out };
}
