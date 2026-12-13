// "Ma plus grosse aire entourée": the biggest area completely encircled by your traces.
// Works per network (the same pieces as "Mon plus grand réseau": explored pixels at most `gap`
// apart), each on the grid of its own bbox + a small margin, never on the bbox of all your traces.
//
// Definition, per network, on its explored pixels (~6 m), always at full resolution:
//  1. closing (dilate then erode, 3×3): gaps of 1 or 2 missing pixels (≈ 12 m) across a trace are
//     sealed, so a GPS dropout doesn't open a loop; nothing wider is ever bridged. Straight lines are
//     not thickened, so areas are not distorted.
//  2. outside = the unexplored cells reached from the border of the bbox (4-neighbour flood fill:
//     even a diagonal line is a wall). Everything else is inside the outer contour.
//  3. pockets ("vides" in the app) = the unexplored cells inside (connected fogged holes,
//     4-neighbours). They all count.
//  4. an explored cell counts only if no outside cell is within `rim` pixels of it (default 2 ≈ 12 m,
//     square window). So a line or an out-and-back trace (up to ~4 px ≈ 25 m wide) counts zero, the
//     trace drawing a loop adds nothing (only what it encloses counts), and a neighbourhood walked so
//     densely that no fog is left inside still counts, minus a 12 m rim.
//  enclosed = pockets + counted explored cells. Pockets under `minPocket` m² (GPS specks inside
//  walked ground) are counted as explored.
// Drawn: the frontier (outer contour of the enclosed cells grown by `rim`, so it sits on the trace that
// closes the loop and leaves spurs out; one ring per separate part, no holes), the explored pixels
// inside it, and the biggest pocket's own contour and label point.
// Areas are ground areas: a Web-Mercator pixel is (EARTH / WORLD · cos(lat))² m², taken per row.
//
// The grid is never held cell by cell: each row is a list of runs, so memory and time follow the
// length of the traces, not the size of the bbox, and a network across the whole region is analysed
// with exactly the same tolerance as a single neighbourhood.
import { WORLD, FogMap } from './fog.js';
import { components, toLonLat, byPiece } from './network.js';

const EARTH = 40075016.686; // equator length in m = WORLD pixels

// ---- row-run sets: row y holds the sorted, disjoint, non-touching runs [a[i], b[i]], s[y] <= i < s[y+1] ----
class Runs {
  constructor(H, cap = 1024) { this.H = H; this.s = new Int32Array(H + 1); this.a = new Int32Array(cap); this.b = new Int32Array(cap); this.n = 0; this.r0 = 0; }
  row(y) { this.s[y] = this.r0 = this.n; } // start row y; rows are built in order, every one of them
  add(a, b) { // append to the current row, by increasing a; overlapping or touching runs merge
    const n = this.n;
    if (n > this.r0 && a <= this.b[n - 1] + 1) { if (b > this.b[n - 1]) this.b[n - 1] = b; return; }
    if (n === this.a.length) { const A = new Int32Array(n * 2), B = new Int32Array(n * 2); A.set(this.a); B.set(this.b); this.a = A; this.b = B; }
    this.a[n] = a; this.b[n] = b; this.n = n + 1;
  }
  end() { this.s[this.H] = this.n; return this; }
}
// run of row y holding column x, or -1
function find(R, x, y) {
  let lo = R.s[y], hi = R.s[y + 1] - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (R.b[m] < x) lo = m + 1; else if (R.a[m] > x) hi = m - 1; else return m; }
  return -1;
}
function rowsMap(R, f) { const O = new Runs(R.H, R.n + R.H); for (let y = 0; y < R.H; y++) { O.row(y); f(O, y); } return O.end(); }
const comp = (R, W) => rowsMap(R, (O, y) => { let p = 0; for (let i = R.s[y]; i < R.s[y + 1]; i++) { if (R.a[i] > p) O.add(p, R.a[i] - 1); p = R.b[i] + 1; } if (p < W) O.add(p, W - 1); });
const select = (R, keep) => rowsMap(R, (O, y) => { for (let i = R.s[y]; i < R.s[y + 1]; i++) if (keep(i)) O.add(R.a[i], R.b[i]); });
const widen = (R, d, W) => rowsMap(R, (O, y) => { for (let i = R.s[y]; i < R.s[y + 1]; i++) O.add(Math.max(0, R.a[i] - d), Math.min(W - 1, R.b[i] + d)); });
const inter = (A, B) => rowsMap(A, (O, y) => {
  for (let i = A.s[y], j = B.s[y], ie = A.s[y + 1], je = B.s[y + 1]; i < ie && j < je;) {
    const lo = Math.max(A.a[i], B.a[j]), hi = Math.min(A.b[i], B.b[j]);
    if (lo <= hi) O.add(lo, hi);
    if (A.b[i] < B.b[j]) i++; else j++;
  }
});
// union of rows (set, row) taken in order of their runs' starts
const ptr = new Int32Array(64), lim = new Int32Array(64);
function merge(O, sets, rows) {
  const k = rows.length;
  for (let q = 0; q < k; q++) { ptr[q] = sets[q].s[rows[q]]; lim[q] = sets[q].s[rows[q] + 1]; }
  for (;;) {
    let best = -1, ba = 0;
    for (let q = 0; q < k; q++) if (ptr[q] < lim[q] && (best < 0 || sets[q].a[ptr[q]] < ba)) { best = q; ba = sets[q].a[ptr[q]]; }
    if (best < 0) return;
    O.add(ba, sets[best].b[ptr[best]++]);
  }
}
const union = (A, B) => rowsMap(A, (O, y) => merge(O, [A, B], [y, y]));
const vgrow = (R, r) => rowsMap(R, (O, y) => { const rows = []; for (let v = Math.max(0, y - r); v <= Math.min(R.H - 1, y + r); v++) rows.push(v); merge(O, rows.map(() => R), rows); });
const dilate = (R, r, W) => vgrow(widen(R, r, W), r); // square window of radius r
// connected parts (union-find on runs, 4-neighbours, or 8 with diag = 1): label of a run = index of
// the part's first run in scan order, i.e. its topmost-leftmost cell
function label(R, diag = 0) {
  const p = new Int32Array(R.n); for (let i = 0; i < R.n; i++) p[i] = i;
  const root = i => { while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; } return i; };
  for (let y = 0; y + 1 < R.H; y++) {
    for (let i = R.s[y], j = R.s[y + 1], ie = R.s[y + 1], je = R.s[y + 2]; i < ie && j < je;) {
      if (R.a[j] <= R.b[i] + diag && R.a[i] <= R.b[j] + diag) { const u = root(i), v = root(j); if (u < v) p[v] = u; else if (v < u) p[u] = v; }
      if (R.b[i] < R.b[j]) i++; else j++;
    }
  }
  for (let i = 0; i < R.n; i++) p[i] = root(i);
  return p;
}

// Outer contour of the 4-connected region holding cell (x0, y0), its first cell in scan order,
// along cell edges, region on the right (clockwise on screen). Corners only, as flat x, y in cell
// corner units. inR(x, y): cell in the region. Margin cells are never in, so no bounds checks.
let pts = new Int32Array(1 << 14);
function trace(inR, x0, y0) {
  let n = 0;
  const add = (x, y) => { if (n + 2 > pts.length) { const p = new Int32Array(pts.length * 2); p.set(pts); pts = p; } pts[n++] = x; pts[n++] = y; };
  add(x0, y0);
  let x = x0 + 1, y = y0, dx = 1, dy = 0;
  while (x !== x0 || y !== y0) {
    const rx = -dy, ry = dx; // right of the heading
    const ar = inR(x + ((dx + rx - 1) >> 1), y + ((dy + ry - 1) >> 1)), al = inR(x + ((dx - rx - 1) >> 1), y + ((dy - ry - 1) >> 1));
    // ahead-right out: turn right; both ahead in: turn left; else straight (a diagonal touch is not a link)
    const ndx = !ar ? rx : al ? -rx : dx, ndy = !ar ? ry : al ? -ry : dy;
    if (ndx !== dx || ndy !== dy) { add(x, y); dx = ndx; dy = ndy; }
    x += dx; y += dy;
  }
  return pts.slice(0, n);
}

// Douglas-Peucker on a closed ring (flat x, y), iterative: indices of the points kept
function simplify(p, tol) {
  const m = p.length / 2, keep = new Uint8Array(m + 1), t2 = tol * tol;
  const X = i => p[2 * (i % m)], Y = i => p[2 * (i % m) + 1];
  let k = 0, best = -1;
  for (let i = 1; i < m; i++) { const d = (X(i) - X(0)) ** 2 + (Y(i) - Y(0)) ** 2; if (d > best) { best = d; k = i; } }
  keep[0] = keep[k] = keep[m] = 1;
  const st = [0, k, k, m];
  while (st.length) {
    const b = st.pop(), a = st.pop(), ax = X(a), ay = Y(a), vx = X(b) - ax, vy = Y(b) - ay, L = vx * vx + vy * vy;
    let worst = t2, w = -1;
    for (let i = a + 1; i < b; i++) {
      const u = L ? Math.max(0, Math.min(1, ((X(i) - ax) * vx + (Y(i) - ay) * vy) / L)) : 0;
      const d = (X(i) - ax - u * vx) ** 2 + (Y(i) - ay - u * vy) ** 2;
      if (d > worst) { worst = d; w = i; }
    }
    if (w >= 0) { keep[w] = 1; st.push(a, w, w, b); }
  }
  const out = []; for (let i = 0; i < m; i++) if (keep[i]) out.push(i);
  return out;
}

// A cell surely inside a region (in(x, y)) of bbox bx0..bx1 × by0..by1, and central: the sample
// farthest from the border (chamfer 3-4 distance) on a grid of at most ~65k samples. null if none in.
function innerCell(inP, bx0, bx1, by0, by1) {
  const s = Math.max(1, Math.ceil(Math.sqrt((bx1 - bx0 + 1) * (by1 - by0 + 1) / 65536)));
  const cw = Math.floor((bx1 - bx0) / s) + 1, ch = Math.floor((by1 - by0) / s) + 1, P = cw + 2;
  const d = new Uint16Array(P * (ch + 2));
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) if (inP(bx0 + i * s, by0 + j * s)) d[(j + 1) * P + i + 1] = 65535;
  for (let k = P + 1; k < d.length - P; k++) if (d[k]) d[k] = Math.min(d[k], d[k - 1] + 3, d[k - P] + 3, d[k - P - 1] + 4, d[k - P + 1] + 4);
  let best = 0, bk = -1;
  for (let k = d.length - P - 2; k > P; k--) if (d[k]) {
    d[k] = Math.min(d[k], d[k + 1] + 3, d[k + P] + 3, d[k + P + 1] + 4, d[k + P - 1] + 4);
    if (d[k] >= best) { best = d[k]; bk = k; }
  }
  return bk < 0 ? null : [bx0 + (bk % P - 1) * s, by0 + (Math.floor(bk / P) - 1) * s];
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

function analyse(xs, ys, idx, { rim, minPocket, maxPts }) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const k of idx) { const x = xs[k], y = ys[k]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const M = rim + 3, W = x1 - x0 + 1 + 2 * M, H = y1 - y0 + 1 + 2 * M, ox = x0 - M, oy = y0 - M; // cell (x, y) = pixel (ox + x, oy + y)
  // Bucket by row before sorting. Each x fits in 32 bits even at full
  // resolution, so no world-sized composite keys or global sort are needed.
  const offset = new Int32Array(H + 1), columns = new Int32Array(idx.length);
  for (const k of idx) offset[ys[k] - oy + 1]++;
  for (let y = 1; y <= H; y++) offset[y] += offset[y - 1];
  const next = offset.slice();
  for (const k of idx) columns[next[ys[k] - oy]++] = xs[k] - ox;
  const X = new Runs(H, Math.min(idx.length + 1, 65536));
  for (let y = 0; y < H; y++) {
    X.row(y);
    const start = offset[y], end = offset[y + 1];
    if (end - start > 1) columns.subarray(start, end).sort();
    for (let i = start; i < end; i++) X.add(columns[i], columns[i]);
  }
  X.end();
  // ground area of one cell, per row
  const wRow = new Float64Array(H), px = EARTH / WORLD;
  for (let y = 0; y < H; y++) { const c = Math.cos(Math.atan(Math.sinh(Math.PI * (1 - 2 * (oy + y + .5) / WORLD)))); wRow[y] = px * px * c * c; }
  const area = R => { let s = 0; for (let y = 0; y < H; y++) for (let i = R.s[y]; i < R.s[y + 1]; i++) s += wRow[y] * (R.b[i] - R.a[i] + 1); return s; };

  // 1. closing; erosion = complement of the dilated complement. The margin keeps it off the edges.
  const closed = comp(dilate(comp(dilate(X, 1, W), W), 1, W), W);
  // 2-3. fogged parts: the one of row 0 (all margin) is outside, the others are pockets or specks
  const fog = comp(closed, W), lab = label(fog), out = lab[fog.s[0]];
  const parts = new Map(); // label -> { area, bbox in cells }
  for (let y = 0; y < H; y++) for (let i = fog.s[y]; i < fog.s[y + 1]; i++) {
    const l = lab[i]; if (l === out) continue;
    let p = parts.get(l); if (!p) parts.set(l, p = { area: 0, l, x0: W, x1: 0, y0: y, y1: y });
    p.area += wRow[y] * (fog.b[i] - fog.a[i] + 1); p.y1 = y;
    if (fog.a[i] < p.x0) p.x0 = fog.a[i]; if (fog.b[i] > p.x1) p.x1 = fog.b[i];
  }
  const inside = select(fog, i => lab[i] !== out), outside = select(fog, i => lab[i] === out);
  // 4. counted explored cells: no outside cell within `rim`
  const nearOut = dilate(outside, rim, W), counted = inter(closed, comp(nearOut, W));
  const big = [...parts.values()].filter(p => p.area >= minPocket).sort((a, b) => b.area - a.area);
  const fogged = big.reduce((s, p) => s + p.area, 0), specks = [...parts.values()].reduce((s, p) => s + p.area, 0) - fogged;
  const explored = area(counted) + specks;
  const E = union(inside, counted); // the enclosed cells: pockets, specks, counted explored
  const ll = (x, y) => { const p = toLonLat(ox + x, oy + y); return [p[1], p[0]]; };
  const ring = (p, tol) => simplify(p, tol).map(k => ll(p[2 * k], p[2 * k + 1]));
  const pockets = big.map(p => {
    const sw = toLonLat(ox + p.x0, oy + p.y1 + 1), ne = toLonLat(ox + p.x1 + 1, oy + p.y0);
    return { area: p.area, bbox: [sw[0], sw[1], ne[0], ne[1]] };
  });
  // biggest pocket: a label point inside it, and its contour
  if (big.length) {
    const p = big[0], inP = (x, y) => { const i = find(fog, x, y); return i >= 0 && lab[i] === p.l; };
    const c = innerCell(inP, p.x0, p.x1, p.y0, p.y1) || [fog.a[p.l], p.y0]; // p.l: first run, in row p.y0
    [pockets[0].lon, pockets[0].lat] = toLonLat(ox + c[0] + .5, oy + c[1] + .5);
    const raw = trace(inP, fog.a[p.l], p.y0);
    let tol = 1; do { pockets[0].ring = ring(raw, tol); tol *= 2; } while (pockets[0].ring.length > maxPts / 4);
  }
  // bbox of the enclosed cells, and ~150 of them on a regular grid, to tell where the area lies
  let cells = 0, ex0 = W, ex1 = -1, ey0 = H, ey1 = -1;
  for (let y = 0; y < H; y++) if (E.s[y + 1] > E.s[y]) {
    if (y < ey0) ey0 = y; ey1 = y;
    for (let i = E.s[y]; i < E.s[y + 1]; i++) { cells += E.b[i] - E.a[i] + 1; if (E.a[i] < ex0) ex0 = E.a[i]; if (E.b[i] > ex1) ex1 = E.b[i]; }
  }
  const sw = toLonLat(ox + ex0, oy + ey1 + 1), ne = toLonLat(ox + ex1 + 1, oy + ey0);
  const sample = [], st = Math.max(1, Math.floor(Math.sqrt(cells / 150)));
  const pt = (x, y) => sample.push(toLonLat(ox + x + .5, oy + y + .5));
  for (let y = 0; y < H; y += st) for (let i = E.s[y]; i < E.s[y + 1]; i++) for (let c = Math.ceil(E.a[i] / st) * st; c <= E.b[i]; c += st) pt(c, y);
  if (!sample.length) for (let y = 0; y < H; y++) for (let i = E.s[y]; i < E.s[y + 1]; i++) pt((E.a[i] + E.b[i]) >> 1, y);
  // frontier region: enclosed cells grown by `rim` (square window), never on outside cells; one outer
  // contour per part holding enclosed cells (bits of other traces caught across a thin wall hold none)
  const R = inter(dilate(E, rim, W), comp(outside, W)), rl = label(R), keep = new Uint8Array(R.n);
  for (let y = 0; y < H; y++) for (let i = E.s[y], j = R.s[y]; i < E.s[y + 1]; i++) { while (R.b[j] < E.a[i]) j++; keep[rl[j]] = 1; }
  const inR = (x, y) => { const i = find(R, x, y); return i >= 0 && keep[rl[i]] === 1; };
  const raws = [];
  for (let y = 0; y < H; y++) for (let i = R.s[y]; i < R.s[y + 1]; i++) if (rl[i] === i && keep[i]) raws.push(trace(inR, R.a[i], y));
  let frontier, tol = 1;
  do { frontier = raws.map(p => ring(p, tol)).filter(r => r.length > 2); tol *= 2; } while (frontier.reduce((s, r) => s + r.length, 0) > maxPts);
  // explored pixels inside the frontier, its holes included: all but the part of the rest (8-neighbours)
  // that holds the margin
  const K = select(R, i => keep[rl[i]] === 1), rest = comp(K, W), restLab = label(rest, 1), far = restLab[rest.s[0]];
  const drawn = inter(X, comp(select(rest, i => restLab[i] === far), W));
  const map = new FogMap();
  for (let y = 0; y < H; y++) for (let i = drawn.s[y]; i < drawn.s[y + 1]; i++) setRun(map, oy + y, ox + drawn.a[i], ox + drawn.b[i]);
  return { pixels: idx.length, enclosed: explored + fogged, fogged, pockets, scale: 1, sample,
    bbox: ex1 < 0 ? null : [sw[0], sw[1], ne[0], ne[1]], map, frontier };
}

// Top `top` networks by enclosed area. Only the `cand` biggest networks (by pixels) are looked at.
export function enclosedAreas(fog, { gap = 2, top = 5, cand = 30, minPx = 40, rim = 2, minPocket = 250, maxPts = 20000, comps = components(fog, gap) } = {}) {
  const { n, xs, ys, size } = comps;
  const roots = [...size.entries()].filter(e => e[1] >= minPx).sort((a, b) => b[1] - a[1]).slice(0, cand);
  const { order, start } = byPiece(comps, roots.map(r => r[0]));
  const res = roots.map((_, s) => analyse(xs, ys, order.subarray(start[s], start[s + 1]), { rim, minPocket, maxPts }));
  return { total: n, comps: res.filter(r => r.enclosed > 0).sort((a, b) => b.enclosed - a.enclosed).slice(0, top) };
}
