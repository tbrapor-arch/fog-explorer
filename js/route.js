// Walking routes that favour unexplored streets.
// Cost of a segment = length x (explored ? 1 : alpha). alpha < 1 makes new streets "cheaper",
// so the shortest path bends toward them; a lower alpha accepts bigger detours.
import { distM, spans, uncovered } from './streets.js';

class Heap {
  constructor() { this.k = []; this.v = []; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
  get size() { return this.k.length; }
}

const BIG = /^(trunk|primary|secondary)(_link)?$/;
const SMALL = /^(footway|path|steps|pedestrian|living_street|track|bridleway)$/;

// Pedestrian crossings and sidewalks are not in the street data, so the paths of a square or a
// park often touch the streets without being joined to them (e.g. the middle of place
// Denfert-Rochereau). Such islands are joined to the nearest node of another piece of the
// network if it is within LINK_M: that short link stands for the missing crossing.
const LINK_M = 35;

export class Graph {
  constructor(net, opts = {}) {
    this.net = net;
    this.idx = new Map(); this.coords = [];
    const ids = [];
    const id = n => { let i = this.idx.get(n); if (i === undefined) { i = ids.length; this.idx.set(n, i); ids.push(n); this.coords.push(net.nodes.get(n)); } return i; };
    this.adj = [];
    // this.segs = the network's segments + the crossing links added below (same indices first)
    this.segs = net.segs.slice();
    net.segs.forEach((s, si) => {
      const a = id(s.a), b = id(s.b);
      (this.adj[a] ||= []).push(b, si); (this.adj[b] ||= []).push(a, si);
    });
    this.joinIslands();
    this.setCharm(opts.charm);
  }
  // union-find over graph nodes
  components() {
    const n = this.coords.length, up = new Int32Array(n);
    for (let i = 0; i < n; i++) up[i] = i;
    const find = x => { while (up[x] !== x) { up[x] = up[up[x]]; x = up[x]; } return x; };
    for (let u = 0; u < n; u++) { const a = this.adj[u]; if (a) for (let j = 0; j < a.length; j += 2) { const x = find(u), y = find(a[j]); if (x !== y) up[x] = y; } }
    return { find, up };
  }
  joinIslands() {
    const n = this.coords.length;
    if (!n) return;
    const { find, up } = this.components();
    const size = new Map();
    for (let i = 0; i < n; i++) if (this.adj[i]) { const r = find(i); size.set(r, (size.get(r) || 0) + 1); }
    let mainRoot = -1, mainSize = 0;
    for (const [r, s] of size) if (s > mainSize) { mainSize = s; mainRoot = r; }
    // spatial grid (~LINK_M cells) of all nodes
    const lat0 = this.coords[0][1], cy = LINK_M / 111320, cx = LINK_M / (111320 * Math.cos(lat0 * Math.PI / 180));
    const grid = new Map(), key = (x, y) => x + ',' + y;
    for (let i = 0; i < n; i++) {
      if (!this.adj[i]) continue;
      const [lon, lat] = this.coords[i], k = key(Math.floor(lon / cx), Math.floor(lat / cy));
      let c = grid.get(k); if (!c) grid.set(k, c = []); c.push(i);
    }
    // for every node outside the main piece: closest node of another piece within LINK_M
    const best = new Map(), bestMain = new Map(); // island root -> [dist, u, v] (any piece / main piece)
    for (let u = 0; u < n; u++) {
      if (!this.adj[u]) continue;
      const ru = find(u); if (ru === mainRoot) continue;
      const [lon, lat] = this.coords[u], gx = Math.floor(lon / cx), gy = Math.floor(lat / cy);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const c = grid.get(key(gx + dx, gy + dy)); if (!c) continue;
        for (const v of c) {
          if (find(v) === ru) continue;
          const d = distM(lon, lat, this.coords[v][0], this.coords[v][1]);
          if (d > LINK_M) continue;
          const b = best.get(ru);
          if (!b || d < b[0]) best.set(ru, [d, u, v]);
          if (find(v) === mainRoot) { const m = bestMain.get(ru); if (!m || d < m[0]) bestMain.set(ru, [d, u, v]); }
        }
      }
    }
    // Kruskal: shortest links first, one per merge
    const cand = [...best.values(), ...bestMain.values()].sort((a, b) => a[0] - b[0]);
    const find2 = x => { while (up[x] !== x) { up[x] = up[up[x]]; x = up[x]; } return x; };
    for (const [d, u, v] of cand) {
      const x = find2(u), y = find2(v); if (x === y) continue;
      up[x] = y;
      const si = this.segs.length;
      // done: a crossing is never "new street" and doesn't count in any commune
      this.segs.push({ a: null, b: null, len: Math.max(d, 1), frac: 1, done: true, w: -1, link: true });
      this.adj[u].push(v, si); this.adj[v].push(u, si);
    }
    // pieces still apart after linking: snapping prefers the biggest one
    const { find: f3 } = this.components(), cnt = new Map();
    for (let i = 0; i < n; i++) if (this.adj[i]) { const r = f3(i); cnt.set(r, (cnt.get(r) || 0) + 1); }
    let r0 = -1, m0 = 0; for (const [r, s] of cnt) if (s > m0) { m0 = s; r0 = r; }
    this.main = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (this.adj[i] && f3(i) === r0) this.main[i] = 1;
  }
  // "charme": small streets, passages and steps feel cheaper, big roads feel longer
  setCharm(on) {
    this.mult = new Float32Array(this.segs.length).fill(1);
    if (!on) return;
    this.segs.forEach((s, i) => {
      if (s.w < 0) return;
      const hw = this.net.ways[s.w].hw;
      this.mult[i] = BIG.test(hw) ? 1.4 : hw === 'tertiary' || hw === 'service' ? 1.1 : SMALL.test(hw) ? 0.85 : 1;
    });
  }
  // Dijkstra; stops early at `to` if given. used: Set of segs already walked (count as explored)
  run(from, to, alpha, penalty, used, measure = false, order = null, limit = Infinity) {
    const n = this.coords.length, dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), prevSeg = new Int32Array(n).fill(-1);
    const segs = this.segs, mult = this.mult, h = new Heap();
    // Cost includes preferences and penalties. Keep physical metres separately for loops.
    const metres = measure ? new Float64Array(n).fill(Infinity) : null;
    if (metres) metres[from] = 0;
    dist[from] = 0; h.push(0, from);
    while (h.size) {
      const key = h.k[0], u = h.pop();
      if (key !== dist[u]) continue; // a better path already settled this node
      if (key > limit) break;
      if (order) order.push(u);
      if (u === to) break;
      const du = dist[u], a = this.adj[u];
      if (!a) continue;
      for (let j = 0; j < a.length; j += 2) {
        const v = a[j], si = a[j + 1], s = segs[si];
        const fresh = used?.has(si) ? 0 : uncovered(s);
        let c = s.len * (1 - fresh * (1 - alpha)) * mult[si];
        if (penalty && penalty.has(si)) c *= penalty.get(si);
        const nd = du + c;
        if (nd < dist[v] - 1e-9) { dist[v] = nd; prev[v] = u; prevSeg[v] = si; if (metres) metres[v] = metres[u] + s.len; h.push(nd, v); }
      }
    }
    return { dist, prev, prevSeg, metres };
  }
  pathTo(t, from, to) {
    if (from !== to && t.prev[to] < 0) return null;
    const path = [to], segs = [];
    for (let v = to; v !== from; v = t.prev[v]) { segs.push(t.prevSeg[v]); path.push(t.prev[v]); }
    return { path: path.reverse(), segs: segs.reverse() };
  }
  // closest node of the main network (never a cut-off island)
  nearest(lon, lat) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < this.coords.length; i++) {
      if (!this.main[i]) continue;
      const [x, y] = this.coords[i];
      const d = distM(lon, lat, x, y);
      if (d < bd) { bd = d; best = i; }
    }
    return { node: best, dist: bd };
  }
  // Multiple stations share a latitude index. A degree of latitude is
  // always more than 111 km on our sphere, including across the date line.
  stationIndex() {
    const ids = [];
    for (let i = 0; i < this.coords.length; i++) if (this.main[i]) ids.push(i);
    const latAt = i => this.coords[ids[i]][1];
    ids.sort((a,b) => this.coords[a][1] - this.coords[b][1]);
    return (lon, lat, max = Infinity) => {
      let lo = 0, hi = ids.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (latAt(mid) < lat) lo = mid + 1; else hi = mid;
      }
      let node = -1, dist = max;
      for (const step of [-1, 1]) {
        for (let i = step < 0 ? lo - 1 : lo; i >= 0 && i < ids.length; i += step) {
          if (Math.abs(latAt(i) - lat) * 111000 > dist) break;
          const id = ids[i], d = distM(lon, lat, ...this.coords[id]);
          if (d < dist || (d === dist && id < node)) { node = id; dist = d; }
        }
      }
      return { node, dist: node < 0 ? Infinity : dist };
    };
  }
  // penalty: Map(segIndex -> multiplier) used to avoid reusing segments on the way back
  shortest(from, to, alpha, penalty, used) {
    return this.pathTo(this.run(from, to, alpha, penalty, used), from, to);
  }
  describe(parts) {
    const segs = [].concat(...parts.map(p => p.segs)), nodes = [];
    parts.forEach((p, i) => nodes.push(...(i ? p.path.slice(1) : p.path)));
    const seen = new Set(), isNew = [], coords = [this.coords[nodes[0]]];
    let len = 0, fresh = 0;
    for (const [i,si] of segs.entries()) {
      const s=this.segs[si], repeated=seen.has(si);
      len += s.len;
      if (!repeated) fresh += s.len * uncovered(s);
      const a=this.coords[nodes[i]], b=this.coords[nodes[i+1]];
      spans(s,a,b,(_,end,covered)=>{
        coords.push(end);
        isNew.push(!covered && !repeated);
      }, this.idx.get(s.b)===nodes[i]);
      seen.add(si);
    }
    return { len, fresh, segs, isNew, coords };
  }
}

export const PROFILES = [
  { key: 'direct', label: 'Direct', alpha: 1 },
  { key: 'mix', label: 'Équilibré', alpha: 0.55 },
  { key: 'aventure', label: 'Aventure', alpha: 0.3 },
];

export function routesAB(g, a, b) {
  if (a === b) return [];
  const out = [];
  for (const p of PROFILES) {
    const r = g.shortest(a, b, p.alpha);
    if (!r) return null;
    const d = g.describe([r]);
    if (out.some(o => Math.abs(o.len - d.len) < 5 && Math.abs(o.fresh - d.fresh) < 5)) continue;
    out.push({ ...d, label: p.label });
  }
  return out;
}

// Pick a first waypoint in each direction using actual walking distances. From
// each waypoint one more tree gives all possible second turns at once. The
// start tree is also the return tree because the pedestrian graph is undirected.
function finish(steps) {
  let r;
  do { r = steps.next(); } while (!r.done);
  return r.value;
}
export const routesLoop = (...args) => finish(loopSteps(...args));
export function* loopSteps(g, start, targetM) {
  if (!g.coords[start] || !(targetM > 0)) return [];
  const [lon, lat] = g.coords[start], scale = Math.cos(lat * Math.PI / 180);
  const home = g.run(start, -1, 0.6, null, null, true);
  const sector = new Uint8Array(g.coords.length), anchors = new Map(), candidates = [];
  for (let v = 0; v < g.coords.length; v++) {
    const [x, y] = g.coords[v];
    const k = sector[v] = (Math.round(Math.atan2(y - lat, (x - lon) * scale) * 6 / Math.PI) + 12) % 12;
    const d = home.metres[v];
    if (d < targetM * 0.12 || d > targetM * 0.55) continue;
    const error = Math.abs(d - targetM * (k % 2 ? 0.39 : 0.31));
    if (!anchors.has(k) || error < anchors.get(k).error) anchors.set(k, { v, error });
  }
  for (const { v } of anchors.values()) {
    yield;
    const first = g.pathTo(home, start, v);
    const penalty = new Map(first.segs.map(si => [si, 5]));
    const onward = g.run(v, -1, 0.6, penalty, null, true);
    // Keep a small, geographically varied shortlist before unpacking paths.
    const turns = new Map();
    for (let w = 0; w < sector.length; w++) {
      // Turning back along the same edge adds distance without exploring a street.
      if (w !== start && onward.prevSeg[w] === home.prevSeg[w]) continue;
      const length = home.metres[v] + onward.metres[w] + home.metres[w];
      const error = Math.abs(length - targetM);
      if (error > targetM * 0.15) continue;
      const key = w === start ? -1 : sector[w];
      if (!turns.has(key) || error < turns.get(key).error) turns.set(key, { w, error });
    }
    for (const { w, error } of turns.values()) {
      const back = g.pathTo(home, start, w);
      back.path.reverse();
      back.segs.reverse();
      const d = g.describe([first, g.pathTo(onward, v, w), back]);
      const unique = new Set(d.segs);
      let repeated = d.len;
      for (const si of unique) repeated -= g.segs[si].len;
      repeated = Math.max(0, repeated);
      // A dead end with no cycle is an out-and-back, not a loop.
      if (repeated >= d.len * 0.45) continue;
      const score = targetM * d.fresh / d.len - 4 * error - 3 * repeated;
      candidates.push({ ...d, unique, repeated, score, error });
    }
  }
  const close = candidates.some(c => c.error <= targetM * 0.05);
  const picks = [];
  for (const c of candidates.sort((a, b) => b.score - a.score)) {
    if (close && c.error > targetM * 0.05) continue;
    if (picks.some(p => {
      let shared = 0;
      for (const si of c.unique) if (p.unique.has(si)) shared += g.segs[si].len;
      return shared > 0.65 * Math.min(c.len - c.repeated, p.len - p.repeated);
    })) continue;
    picks.push(c);
    if (picks.length === 3) break;
  }
  return picks.map(({ unique, ...r }, i) => ({ ...r, label: 'Boucle ' + 'ABC'[i] }));
}

export function toGPX(coords, name) {
  const pts = coords.map(([lon, lat]) => `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Fog Explorer" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>${pts}</trkseg></trk></gpx>`;
}

// "Cocher une commune": greedy orienteering. From the current point, go to the reachable spot that
// collects the most new metres inside the commune per metre walked, while keeping enough budget to
// reach a finish (the start for a loop, or the nearest station). Repeat, then walk to the finish.
export function prepareCommune(g, start, ends) {
  // One exact, unweighted return tree for both budgets, including the
  // path to take if a more scenic return would exceed the limit.
  const n = g.coords.length, h = new Heap();
  const dist = new Float64Array(n).fill(Infinity);
  const next = new Int32Array(n).fill(-1), edge = new Int32Array(n);
  for (const e of new Set(ends)) { dist[e] = 0; h.push(0, e); }
  while (h.size) {
    const key = h.k[0], u = h.pop(), a = g.adj[u];
    if (key !== dist[u]) continue;
    for (let j = 0; j < a.length; j += 2) {
      const v = a[j], si = a[j+1], nd = dist[u] + g.segs[si].len;
      if (nd < dist[v]) {
        dist[v] = nd; next[v] = u; edge[v] = si;
        h.push(nd, v);
      }
    }
  }
  const order = [];
  const first = g.run(start, -1, 0.35, null, null, false, order);
  return { dist, next, edge, order, first };
}

export const routeCommune = (...args) => finish(communeSteps(...args));
export function* communeSteps(g, start, { budget, inArea, ends, shared = prepareCommune(g, start, ends) }) {
  const segs = g.segs, used = new Set(), parts = [], n = g.coords.length;
  if (shared.dist[start] > budget) return null;
  const toEnd = v => shared.dist[v] * 1.1;
  const real = new Float64Array(n), gain = new Float64Array(n);
  let cur = start, walked = 0;
  for (let iter = 0; iter < 80; iter++) {
    yield;
    // Dijkstra already finalizes vertices in increasing cost order. No
    // extra sort. No feasible leg can cost over 1.4 times its real length.
    const idx = iter ? [] : shared.order;
    const t = iter ? g.run(cur, -1, 0.35, null, used, false, idx, 1.4 * (budget - walked)) : shared.first;
    real[cur] = 0; gain[cur] = 0;
    let best = -1, bs = 0;
    for (const v of idx) {
      if (v === cur) continue;
      const p = t.prev[v], si = t.prevSeg[v], s = segs[si];
      real[v] = real[p] + s.len;
      gain[v] = gain[p] + (!used.has(si) && inArea(si) ? s.len * uncovered(s) : 0);
      if (gain[v] < 120 || walked + real[v] + toEnd(v) > budget) continue;
      const sc = gain[v] / (real[v] + 150);
      if (sc > bs || (sc === bs && (t.dist[v] < t.dist[best] || (t.dist[v] === t.dist[best] && v < best)))) { bs = sc; best = v; }
    }
    if (best < 0) break;
    const p = g.pathTo(t, cur, best);
    parts.push(p); p.segs.forEach(s => used.add(s)); walked += real[best]; cur = best;
  }
  // last leg: avoid repeating streets if it still fits the budget, else the shortest way
  const realLen = p => p.segs.reduce((m, si) => m + segs[si].len, 0);
  let e = cur;
  if (shared.dist[cur] > 0) {
    yield;
    const t = g.run(cur, -1, 0.6, new Map([...used].map(s => [s, 2])), used);
    e = ends.reduce((a,b) => t.dist[b] < t.dist[a] ? b : a);
    let last = g.pathTo(t, cur, e);
    if (!last || walked + realLen(last) > budget) {
      last = { path: [cur], segs: [] };
      e = cur;
      while (shared.next[e] !== -1) {
        last.segs.push(shared.edge[e]); e = shared.next[e]; last.path.push(e);
      }
    }
    parts.push(last);
  }
  if (!parts.length) return null;
  const d = g.describe(parts);
  if (d.len > budget) return null;
  const seen = new Set(); let freshIn = 0;
  for (const si of d.segs) { if (!seen.has(si) && inArea(si)) freshIn += segs[si].len * uncovered(segs[si]); seen.add(si); }
  return { ...d, freshIn, end: e };
}

// KML (Google Maps / Google Earth): the exact route as one line, plus start and finish pins.
export function toKML(coords, name, isNew) {
  const c = ps => ps.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
  const esc = t => String(t).replace(/[&<>]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[m]));
  const a = coords[0], b = coords[coords.length - 1];
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(name)}</name>
<Style id="r"><LineStyle><color>ffd47f2b</color><width>6</width></LineStyle></Style>
<Placemark><name>${esc(name)}</name><styleUrl>#r</styleUrl><LineString><tessellate>1</tessellate><coordinates>${c(coords)}</coordinates></LineString></Placemark>
<Placemark><name>Départ</name><Point><coordinates>${c([a])}</coordinates></Point></Placemark>
<Placemark><name>Arrivée</name><Point><coordinates>${c([b])}</coordinates></Point></Placemark>
</Document></kml>`;
}
