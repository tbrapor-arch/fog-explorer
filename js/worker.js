// Heavy computing, off the main thread so the map never freezes: matching streets with your
// traces, commune statistics, routes, biggest network, biggest encircled area. Runs in this
// browser like the rest: the traces it receives come from the page and go nowhere else.
let countSites = false;
import { compareImport } from './journal.js';
import { coverage } from './hk.js';
import { FogMap, WORLD } from './fog.js';
import { configureStats, spans, buildNetwork, summarize, inGeometry, geomBbox, km } from './streets.js';
import { Graph, routesAB, loopSteps, prepareCommune, communeSteps } from './route.js';
import { largestNetworks, components } from './network.js';
import { enclosedAreas } from './enclosed.js';
import * as data from './data.js';
import { closeDb } from './store.js';

let fog = null, touchedCache = null, netCache = null, areaCache = null, compCache = null, idfP = null, appBase = null;
const ll = p => [p[1], p[0]];
const midIn = (net, geom) => s => { const a = net.nodes.get(s.a), b = net.nodes.get(s.b); return inGeometry((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, geom); };

// Batch adjacent parts of a way only when their coverage agrees.
function packLines(net, inside) {
  const out = { done: [], road: [], path: [], donePath: [], green: [], greenPath: [] };
  let line, kind, lastB, lastW;
  for (let i=0; i<net.segs.length; i++) {
    if (inside && !inside[i]) { line=null; continue; }
    const s = net.segs[i], path = net.ways[s.w].path;
    if (s.w!==lastW || s.a!==lastB) line=null;
    spans(s,net.nodes.get(s.a),net.nodes.get(s.b),(a,b,covered)=>{
      const key = s.cemetery && !covered && !countSites ? (path ? 'greenPath' : 'green') : path ? (covered ? 'donePath':'path') : (covered ? 'done':'road');
      if (!line || kind!==key) { line=[ll(a)]; out[key].push(line); kind=key; }
      line.push(ll(b));
    });
    lastW=s.w; lastB=s.b;
  }
  return out;
}
function remainingLines(net,segs) {
  const lines=[];
  for (const s of segs) spans(s,net.nodes.get(s.a),net.nodes.get(s.b),(a,b,covered)=>{
    if (!covered) lines.push([ll(a),ll(b)]);
  });
  return lines;
}
// Inside Île-de-France or not, from a sample of a piece's points: 'in', 'part' or 'out' (null if
// the departments are unavailable). A point counts as inside if it or a point ~150 m around it is in
// a department: the published outlines are simplified, this keeps borders and slivers from flagging.
const idfDepts = () => (idfP ||= fetch(new URL('geo/departements-idf.geojson', appBase))
  .then(r => r.json()).then(g => g.features.map(f => ({ geom: f.geometry, bb: geomBbox(f.geometry) }))).catch(() => (idfP = null)));
async function idfTag(pts) {
  const depts = data.isHK ? (await data.loadCommunes()).map(f => ({geom:f.geom,bb:f.bbox})) : await idfDepts();
  if (!depts || !pts?.length) return null;
  const inIdf = (lon, lat) => depts.some(d => lat >= d.bb[0] && lat <= d.bb[2] && lon >= d.bb[1] && lon <= d.bb[3] && inGeometry(lon, lat, d.geom));
  const D = 0.002;
  let ins = 0;
  for (const [lon, lat] of pts) if ([[0, 0], [D, 0], [-D, 0], [0, D], [0, -D]].some(([a, b]) => inIdf(lon + a * 1.5, lat + b))) ins++;
  return ins === pts.length ? 'in' : ins === 0 ? 'out' : 'part';
}
const pctOf = st => ({ p: st.roads.total ? st.roads.done / st.roads.total : 0, fin: st.finished, n: st.streets, km: st.roads.total });

// Allow cancellation messages between graph searches without copying the
// street graph to another worker or throwing away warm map caches.
async function compute(steps, signal) {
  let last = performance.now();
  for (;;) {
    signal.throwIfAborted();
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() - last >= 12) {
      await new Promise(resolve => setTimeout(resolve, 0));
      last = performance.now();
    }
  }
}

data.onDataUpdate(() => { touchedCache = null; });
const api = {
  journal(job,prog,signal) { return compareImport(job,fog,data,prog,signal); },
  init({ base, hk = false, former = false, options = {} }) { configureStats(options); countSites = options.sites; data.setRegion(hk, former); data.setBase(base); appBase = base; },
  setFog(s) { fog = s ? FogMap.deserialize(s) : null; touchedCache = netCache = areaCache = compCache = null; },
  closeDb,
  useManifest(m) { data.useManifest(m); },

  // full analysis of an area: statistics, streets left to finish, and the lines to draw
  async analyze({ bbox, geom, radius, code }, prog, signal) {
    const ways = await data.getWays(bbox, prog, code);
    signal.throwIfAborted();
    const net = buildNetwork(ways, fog, { radius, display: true });
    const inside = geom ? Uint8Array.from(net.segs, midIn(net, geom)) : null;
    const st = summarize(net, inside ? (_, i) => inside[i] : undefined);
    const todo = [...st.byName.values()].map(e => ({ name: e.name, total: e.total, done: e.done, left: e.total - e.done, segs: e.segs }))
      .filter(e => e.total >= 20 && e.left > 0).sort((a, b) => b.left - a.left);
    return {
      version: ways.mapVersion || 'overpass', roads: st.roads, formerDone: st.formerDone, cemeteryRoads: st.cemeteryRoads, cemeteryPaths: st.cemeteryPaths, paths: st.paths, finished: st.finished, streets: st.streets,
      todoCount: todo.length, virgin: todo.filter(e => e.done === 0).length,
      todo: todo.slice(0, 80).map(e => ({ name: e.name, total: e.total, done: e.done, left: e.left, lines: remainingLines(net,e.segs) })),
      lines: packLines(net, inside),
    };
  },

  // just the numbers of one commune (map taps, "update all")
  async stats({ code, radius }, prog, signal) {
    const f = await data.communeByCode(code);
    if (!f) throw new Error('Commune inconnue.');
    signal.throwIfAborted();
    const ways = await data.getWays(f.bbox, undefined, code);
    signal.throwIfAborted();
    const net = buildNetwork(ways, fog, { radius, stats:true });
    return { ...pctOf(summarize(net, midIn(net, f.geom))), version: f.older ? 'older' : ways.mapVersion || 'overpass' };
  },

  // explored pixels per commune (1 pixel out of 4 is looked at; only used to know where you have been)
  async touched() {
    if (touchedCache) return touchedCache;
    const feats = await data.loadCommunes();
    if (data.isHK) return (touchedCache = coverage(feats, fog));
    const cell = 0.02, grid = new Map(), counts = {};
    // 180° / 0.02° = 9,000 possible latitude cells, so this key is unique.
    const gridKey = (x, y) => x * 16384 + y;
    feats.forEach((f, i) => {
      const [s, w, n, e] = f.bbox;
      for (let x = Math.floor(w / cell); x <= Math.floor(e / cell); x++) for (let y = Math.floor(s / cell); y <= Math.floor(n / cell); y++) {
        const k = gridKey(x, y); (grid.get(k) || grid.set(k, []).get(k)).push(i);
      }
    });
    if (fog) for (const [key, b] of fog.blocks) {
      const gbx = Math.floor(key / 65536), gby = key % 65536;
      // Each row shares one latitude. Keep precisely the original even x/y samples.
      for (let y = 0; y < 64; y += 2) {
        let lat, row;
        for (let x = 0; x < 64; x += 2) {
          if (!(b[y * 8 + (x >> 3)] & (0x80 >> (x & 7)))) continue;
          if (lat === undefined) {
            lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (gby * 64 + y) / WORLD))) * 180 / Math.PI;
            row = Math.floor(lat / cell);
          }
          const lon = (gbx * 64 + x) / WORLD * 360 - 180;
          const cands = grid.get(gridKey(Math.floor(lon / cell), row));
          if (!cands) continue;
          for (const i of cands) {
            const [s, w, n, e] = feats[i].bbox;
            if (lat < s || lat > n || lon < w || lon > e) continue;
            if (inGeometry(lon, lat, feats[i].geom)) { counts[feats[i].code] = (counts[feats[i].code] || 0) + 1; break; }
          }
        }
      }
    }
    return (touchedCache = counts);
  },

  async network() {
    if (!fog) return null;
    compCache ||= components(fog, 2);
    const r = netCache ||= largestNetworks(fog, { gap: 2, comps: compCache });
    for (const c of r.comps) if (c.idf === undefined) c.idf = await idfTag(c.sample);
    return { pieces: r.pieces, comps: r.comps.map(c => ({ pixels: c.pixels, share: c.share, a: c.a, b: c.b, dist: c.dist, idf: c.idf, map: c.map.serialize() })) };
  },

  // biggest areas fully encircled by your traces (see enclosed.js)
  async enclosed() {
    if (!fog) return null;
    compCache ||= components(fog, 2);
    const r = areaCache ||= enclosedAreas(fog, { gap: 2, comps: compCache });
    for (const c of r.comps) if (c.idf === undefined) c.idf = await idfTag(c.sample);
    return { comps: r.comps.map(c => ({ pixels: c.pixels, enclosed: c.enclosed, fogged: c.fogged, pockets: c.pockets.length,
      bbox: c.bbox, scale: c.scale, idf: c.idf, map: c.map.serialize(), frontier: c.frontier })) };
  },

  stations: ({ bbox }) => data.loadStations(bbox),

  async route({ mode, from, to, target, comBudget, toStation, geom, comName, bbox, charm, radius }, prog, signal) {
    const ways = await data.getWays(bbox, prog);
    signal.throwIfAborted();
    prog('Croisement avec tes traces…');
    const net = buildNetwork(ways, fog, { radius });
    prog('Calcul des itinéraires…');
    const g = new Graph(net, { charm });
    const a = g.nearest(...from);
    if (a.dist > 300) throw new Error('Aucune rue piétonne près du départ.');
    let routes;
    if (mode === 'loop') routes = await compute(loopSteps(g, a.node, target), signal);
    else if (mode === 'com') {
      const inF = midIn(net, geom), inA = net.segs.map(inF);
      let ends = [a.node]; const endNames = new Map();
      if (toStation) {
        ends = [];
        const stations = await data.loadStations(bbox);
        signal.throwIfAborted();
        const nearest = g.stationIndex();
        for (const x of stations) {
          const { node } = nearest(x.lon, x.lat, 250);
          if (node < 0 || endNames.has(node)) continue;
          ends.push(node); endNames.set(node, x.name);
        }
        if (!ends.length) throw new Error('Aucune gare trouvée autour de cette commune. Choisis « Retour au départ ».');
      }
      const shared = prepareCommune(g, a.node, ends);
      routes = [];
      for (const [f, label] of [[0.6, 'Sortie courte'], [1, 'Sortie complète']]) {
        const r = await compute(communeSteps(g, a.node, { budget: comBudget * f, inArea: si => inA[si], ends, shared }), signal);
        if (r && r.freshIn >= 100 && !routes.some(o => Math.abs(o.len - r.len) < 100)) routes.push({ ...r, label, note: `+${km(r.freshIn)} dans ${comName}${endNames.has(r.end) ? ' · arrivée gare ' + endNames.get(r.end) : ''}` });
      }
      if (!routes.length) throw new Error(`Aucune rue nouvelle de ${comName} n'est atteignable avec ${km(comBudget)} depuis ce départ. Augmente la longueur max ou pars d'une gare plus proche.`);
    } else {
      const b = g.nearest(...to);
      if (b.dist > 300) throw new Error("Aucune rue piétonne près de l'arrivée.");
      if (a.node === b.node) throw new Error("Départ et arrivée au même point du réseau. Éloigne les points ou choisis Boucle.");
      routes = routesAB(g, a.node, b.node) || [];
    }
    if (mode === 'loop' && !routes.length) throw new Error("Aucune boucle à moins de 15 % de la distance demandée. Essaie un autre départ ou une autre distance.");
    if (!routes.length) throw new Error("Pas d'itinéraire trouvé. Essaie une autre distance ou un autre départ.");
    return routes.map(r => ({ label: r.label, note: r.note, repeated: r.repeated, len: r.len, fresh: r.fresh, coords: r.coords, isNew: r.isNew }));
  },
};

const active = new Map();
self.onmessage = async e => {
  if (e.data.cancel) { active.get(e.data.cancel)?.abort(); return; }
  const { id, fn, arg } = e.data;
  const controller = new AbortController();
  active.set(id, controller);
  try {
    const ok = await api[fn](arg, (...p) => postMessage({ id, prog: p }), controller.signal);
    if (controller.signal.aborted) return;
    // serialize() created these buffers specifically for this reply. The
    // worker's cached maps retain their own storage for later requests.
    const transfer = ok?.comps?.flatMap(c => [c.map.keys.buffer, c.map.data.buffer]) || [];
    postMessage({ id, ok }, transfer);
  }
  catch (err) { if (!controller.signal.aborted) postMessage({ id, err: err?.message || String(err) }); }
  finally { active.delete(id); }
};
