// "Ma plus grosse aire entourée": the biggest area completely encircled by your traces.
// Works per network (the same pieces as "Mon plus grand réseau": explored pixels at most `gap`
// apart), each on a raster of its own bbox + a small margin, never on the bbox of all your traces.
//
// Definition, per network, on its explored pixels (~6 m):
//  1. closing (dilate then erode, 3×3): gaps of 1 or 2 missing pixels (≈ 12 m) are sealed, so a GPS
//     dropout doesn't open a loop. Straight lines are not thickened, so areas are not distorted.
//  2. outside = the unexplored cells reached from the border of the bbox (4-neighbour flood fill:
//     even a diagonal line is a wall). Everything else is inside the outer contour.
//  3. pockets = the unexplored cells inside (connected fogged holes, 4-neighbours). They all count.
//  4. an explored cell counts only if no outside cell is within `rim` pixels of it (default 2 ≈ 12 m,
//     square window). So a line or an out-and-back trace (up to ~4 px ≈ 25 m wide) counts zero, the
//     trace drawing a loop adds nothing (only what it encloses counts), and a neighbourhood walked so
//     densely that no fog is left inside still counts, minus a 12 m rim.
//  enclosed = pockets + counted explored cells. Pockets under `minPocket` m² (GPS specks inside
//  walked ground) are counted as explored.
// Areas are ground areas: a Web-Mercator pixel is (EARTH / WORLD · cos(lat))² m², taken per row.
// A network whose raster would exceed `budget` cells is downsampled by an integer factor f (cells of
// f×f pixels, areas scaled; the gap that closes a loop then grows to about 2f pixels).
import { WORLD, FogMap } from './fog.js';
import { components, toLonLat, byPiece } from './network.js';

const EARTH = 40075016.686; // equator length in m = WORLD pixels

// explicit stack for the flood fills, grown when needed (no recursion)
let stack = new Int32Array(1 << 16);
const push = (sp, v) => { if (sp === stack.length) { const s = new Int32Array(sp * 2); s.set(stack); stack = s; } stack[sp] = v; return sp + 1; };

// 4-neighbour scanline flood fill: cells equal to `from`, starting at `seed`, become `to`.
// run(y, a, b) is called for each filled run of row y, columns a..b.
function fill(g, W, H, seed, from, to, run) {
  let sp = push(0, seed);
  while (sp) {
    const i = stack[--sp]; if (g[i] !== from) continue;
    const y = (i / W) | 0, row = y * W, end = row + W - 1;
    let a = i, b = i;
    while (a > row && g[a - 1] === from) a--;
    while (b < end && g[b + 1] === from) b++;
    g.fill(to, a, b + 1);
    run(y, a - row, b - row);
    for (const d of [-W, W]) {
      if ((d < 0 && y === 0) || (d > 0 && y === H - 1)) continue;
      let on = false;
      for (let k = a + d, e = b + d; k <= e; k++) {
        if (g[k] === from) { if (!on) { sp = push(sp, k); on = true; } } else on = false;
      }
    }
  }
}

// 3×3 closing in place (t: scratch). The margin keeps explored cells away from the edges,
// so edge rows and columns are never written and stay 0.
function close3(g, t, W, H) {
  for (let y = 1; y < H - 1; y++) for (let i = y * W + 1, e = y * W + W - 1; i < e; i++) t[i] = g[i - 1] | g[i] | g[i + 1];
  for (let y = 1; y < H - 1; y++) for (let i = y * W + 1, e = y * W + W - 1; i < e; i++) g[i] = t[i - W] | t[i] | t[i + W];
  for (let y = 1; y < H - 1; y++) for (let i = y * W + 1, e = y * W + W - 1; i < e; i++) t[i] = g[i - 1] & g[i] & g[i + 1];
  for (let y = 1; y < H - 1; y++) for (let i = y * W + 1, e = y * W + W - 1; i < e; i++) g[i] = t[i - W] & t[i] & t[i + W];
}

// set pixels x0..x1 of row y in a FogMap
function setRun(map, y, x0, x1) {
  const by = y >> 6, ly = (y & 63) * 8;
  for (let x = x0; x <= x1;) {
    const bx = x >> 6, k = bx * 65536 + by;
    let b = map.blocks.get(k); if (!b) map.blocks.set(k, b = new Uint8Array(512));
    for (const e = Math.min(x1, bx * 64 + 63); x <= e; x++) { const lx = x & 63; b[ly + (lx >> 3)] |= 0x80 >> (lx & 7); }
  }
}

// cell values: 0 fog, 1 explored, 2 outside, 3 pocket, 4 speck (tiny pocket), 5 explored and counted
function analyse(xs, ys, idx, { rim, budget, minPocket }) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const k of idx) { const x = xs[k], y = ys[k]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const M = rim + 3;
  let f = 1; while ((Math.floor((x1 - x0) / f) + 1 + 2 * M) * (Math.floor((y1 - y0) / f) + 1 + 2 * M) > budget) f++;
  const W = Math.floor((x1 - x0) / f) + 1 + 2 * M, H = Math.floor((y1 - y0) / f) + 1 + 2 * M;
  const ox = x0 - M * f, oy = y0 - M * f; // cell (cx, cy) = pixels ox + cx·f … + f − 1
  const g = new Uint8Array(W * H), t = new Uint8Array(W * H);
  for (const k of idx) g[Math.floor((ys[k] - oy) / f) * W + Math.floor((xs[k] - ox) / f)] = 1;
  // ground area of one cell, per row
  const wRow = new Float64Array(H), px = EARTH / WORLD * f;
  for (let cy = 0; cy < H; cy++) { const c = Math.cos(Math.atan(Math.sinh(Math.PI * (1 - 2 * (oy + (cy + .5) * f) / WORLD)))); wRow[cy] = px * px * c * c; }

  close3(g, t, W, H);
  fill(g, W, H, 0, 0, 2, () => {}); // corner 0 is in the empty margin
  // explored cells with no outside cell within `rim` (square window): rows first, then columns
  for (let y = 0; y < H; y++) {
    const row = y * W; let last = -1e9, next = 1e9;
    for (let x = 0; x < W; x++) { if (g[row + x] === 2) last = x; t[row + x] = x - last > rim ? 1 : 0; }
    for (let x = W - 1; x >= 0; x--) { if (g[row + x] === 2) next = x; if (next - x <= rim) t[row + x] = 0; }
  }
  for (let i = 0; i < W * H; i++) if (g[i] === 1) {
    let ok = 1; for (let d = -rim; d <= rim && ok; d++) ok = t[i + d * W];
    if (ok) g[i] = 5;
  }
  // pockets
  const pockets = [];
  for (let i = 0; i < W * H; i++) if (g[i] === 0) {
    let area = 0, n = 0, sx = 0, sy = 0, bx0 = W, bx1 = 0, by0 = H, by1 = 0;
    fill(g, W, H, i, 0, 3, (y, a, b) => {
      const len = b - a + 1; area += wRow[y] * len; n += len; sx += (a + b) * len / 2; sy += y * len;
      if (a < bx0) bx0 = a; if (b > bx1) bx1 = b; if (y < by0) by0 = y; if (y > by1) by1 = y;
    });
    if (area < minPocket) { fill(g, W, H, i, 3, 4, () => {}); continue; }
    const c = toLonLat(ox + (sx / n + .5) * f, oy + (sy / n + .5) * f);
    const sw = toLonLat(ox + bx0 * f, oy + (by1 + 1) * f), ne = toLonLat(ox + (bx1 + 1) * f, oy + by0 * f);
    pockets.push({ area, lon: c[0], lat: c[1], bbox: [sw[0], sw[1], ne[0], ne[1]] });
  }
  pockets.sort((a, b) => b.area - a.area);
  const fogged = pockets.reduce((s, p) => s + p.area, 0);
  // counted explored area, bbox of the whole enclosed region, and the two bitmaps to draw
  let explored = 0, cells = 0, ex0 = W, ex1 = -1, ey0 = H, ey1 = -1;
  const map = new FogMap(), pocketMap = new FogMap(), runs = [];
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W;) {
      const v = g[row + x], kind = v >= 4 ? map : v === 3 ? pocketMap : null;
      let e = x + 1;
      while (e < W && (g[row + e] >= 4 ? map : g[row + e] === 3 ? pocketMap : null) === kind) e++;
      if (kind) {
        if (kind === map) explored += wRow[y] * (e - x);
        runs.push(y, x, e); cells += e - x;
        if (x < ex0) ex0 = x; if (e - 1 > ex1) ex1 = e - 1; if (y < ey0) ey0 = y; if (y > ey1) ey1 = y;
        for (let r = 0; r < f; r++) setRun(kind, oy + y * f + r, ox + x * f, ox + e * f - 1);
      }
      x = e;
    }
  }
  const sw = toLonLat(ox + ex0 * f, oy + (ey1 + 1) * f), ne = toLonLat(ox + (ex1 + 1) * f, oy + ey0 * f);
  // ~150 points of the enclosed region on a regular grid, to tell where it lies
  const sample = [], st = Math.max(1, Math.floor(Math.sqrt(cells / 150)));
  const pt = (x, y) => sample.push(toLonLat(ox + (x + .5) * f, oy + (y + .5) * f));
  for (let j = 0; j < runs.length; j += 3) {
    const y = runs[j], x = runs[j + 1], e = runs[j + 2];
    if (y % st === 0) for (let c = Math.ceil(x / st) * st; c < e; c += st) pt(c, y);
  }
  if (!sample.length) for (let j = 0; j < runs.length; j += 3) pt((runs[j + 1] + runs[j + 2]) >> 1, runs[j]);
  return { pixels: idx.length, enclosed: explored + fogged, fogged, pockets, scale: f, sample,
    bbox: ex1 < 0 ? null : [sw[0], sw[1], ne[0], ne[1]], map, pocketMap };
}

// Top `top` networks by enclosed area. Only the `cand` biggest networks (by pixels) are looked at.
export function enclosedAreas(fog, { gap = 2, top = 5, cand = 30, minPx = 40, rim = 2, budget = 40e6, minPocket = 250, comps = components(fog, gap) } = {}) {
  const { n, xs, ys, size } = comps;
  const roots = [...size.entries()].filter(e => e[1] >= minPx).sort((a, b) => b[1] - a[1]).slice(0, cand);
  const { order, start } = byPiece(comps, roots.map(r => r[0]));
  const res = roots.map((_, s) => analyse(xs, ys, order.subarray(start[s], start[s + 1]), { rim, budget, minPocket }));
  return { total: n, comps: res.filter(r => r.enclosed > 0).sort((a, b) => b.enclosed - a.enclosed).slice(0, top) };
}
