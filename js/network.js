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
export function components(fog, gap = 2) {
  // Preserve the original pixel order for sampling and tie-breaking. Group the
  // block offsets by latitude so each row can be scanned from west to east.
  const n = fog.countPixels(), xs = new Int32Array(n), ys = new Int32Array(n);
  const bands = new Map(), offsets = new Int32Array(fog.size * 64 + 1);
  let cursor = 0, offset = 0;
  for (const [key, b] of fog.blocks) {
    const bx = Math.floor(key / 65536) * 64, by = (key % 65536) * 64;
    let band = bands.get(by);
    if (!band) bands.set(by, band = []);
    band.push({ bx, offset });
    for (let y = 0; y < 64; y++) {
      offsets[offset++] = cursor;
      for (let xb = 0; xb < 8; xb++) {
        const v = b[y * 8 + xb]; if (!v) continue;
        for (let bit = 0; bit < 8; bit++) if (v & (0x80 >> bit)) {
          xs[cursor] = bx + xb * 8 + bit;
          ys[cursor++] = by + y;
        }
      }
    }
  }
  offsets[offset] = cursor;

  const root = new Int32Array(n);
  const find = i => {
    while (root[i] !== i) { root[i] = root[root[i]]; i = root[i]; }
    return i;
  };
  // Pixels within gap on one row are already linked. Between two sorted
  // rows it suffices to join the closest pair and advance the leftmost
  // pixel: any other neighbours of that pixel are connected on their row.
  function joinRows(a, b) {
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      const dx = xs[a[i]] - xs[b[j]];
      if (Math.abs(dx) <= gap) {
        const u = find(a[i]), v = find(b[j]);
        if (u !== v) root[u] = v;
      }
      if (dx <= 0) i++; else j++;
    }
  }
  const window = Array.from({ length: gap + 1 }, () => []);
  for (const by of [...bands.keys()].sort((a, b) => a - b)) {
    const band = bands.get(by).sort((a, b) => a.bx - b.bx);
    for (let y = 0; y < 64; y++) {
      const row = window[(by + y) % window.length];
      row.length = 0;
      let prev = -1;
      for (let k = 0; k < band.length; k++) {
        const pos = band[k].offset + y;
        for (let i = offsets[pos]; i < offsets[pos + 1]; i++) {
          root[i] = prev >= 0 && xs[i] - xs[prev] <= gap ? root[prev] : i;
          row.push(i);
          prev = i;
        }
      }
      if (!row.length) continue;
      for (const other of window) {
        if (other !== row && other.length && by + y - ys[other[0]] <= gap) joinRows(row, other);
      }
    }
  }
  const size = new Map();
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
