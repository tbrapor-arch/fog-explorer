// Public map data used by the app: streets, stations and commune limits.
// Everything is built once a month from OpenStreetMap and geo.api.gouv.fr (see tools/), published
// next to the app, then SAVED ON THE PHONE (IndexedDB) the first time it is needed. After that,
// looking at a commune, searching one or finding "the commune where I am" needs no network at all.
// Shared by the page and by the worker that does the heavy computing.
import { idbGet, idbSet, idbGetMany, idbEach } from './store.js';
import { fetchWays, fetchStations, cellsFor, gunzipJSON, decodeTile, tilesFor, geomBbox, inGeometry } from './streets.js';

export let isHK = false;
let historical = false;
export function setRegion(hk, former = false) { isHK = hk; historical = !hk && former; }
export const regionKey = key => isHK ? 'hk:' + key : historical && ['lastCommune','recents'].includes(key) ? 'old:' + key : key;

let BASE = typeof document !== 'undefined' ? document.baseURI : self.location.href;
export const setBase = u => { BASE = u; };
const url = p => new URL(p, BASE).href;
const bytesOf = async r => new Uint8Array(await r.arrayBuffer());

// ---- manifest: what is published, and when it was built ----
// The last known manifest is used right away (no waiting on the network to open a commune);
// a fresh one is fetched in the background and takes over as soon as it arrives.
let manifest, manifestP = null;
const listeners = new Set();
export const onDataUpdate = fn => listeners.add(fn);
const versions = new WeakMap();
export function mapVersion(m = manifest) {
  if (!m) return 'overpass';
  if (!versions.has(m)) {
    // Include same-day rebuilds. Only public map metadata enters this cache key.
    let hash = 2166136261;
    for (const c of JSON.stringify(m.sha256 || m.tiles || {})) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
    versions.set(m, [m.date, m.communes?.date, hash].join('/'));
  }
  return versions.get(m);
}
export function useManifest(m) {
  const changed = manifest !== undefined && mapVersion(manifest) !== mapVersion(m);
  manifest = m;
  if (changed) {
    tileMem.clear(); stationsAll = communesP = null;
    for (const fn of listeners) fn(m);
  }
}
async function refreshManifest() {
  const r = await fetch(url('data/manifest.json'), { cache: 'no-cache' });
  const m = r.ok ? await r.json() : null;
  if (m) {
    useManifest(m);
    idbSet('manifest', m);
  }
  return m;
}
export function getManifest() {
  if (isHK) return Promise.resolve(null);
  if (manifest !== undefined) return Promise.resolve(manifest);
  return manifestP ||= (async () => {
    await migrateTiles();
    const saved = await idbGet('manifest');
    if (manifest !== undefined) return manifest;
    if (saved) { manifest = saved; refreshManifest().catch(() => {}); }
    else { try { manifest = await refreshManifest(); } catch (e) { manifest = null; } manifest ??= null; }
    return manifest;
  })();
}

// Older versions kept one copy of each tile per month (`tile:<date>:<key>`), which grew by
// 30 MB every month. Tiles now live under `tile:<key>` with their date, replaced in place.
async function migrateTiles() {
  if (await idbGet('tilesV2')) return;
  await idbEach('tile:20', (key, val, cur, store) => {
    const m = /^tile:(\d{4}-\d\d-\d\d):(.+)$/.exec(key);
    if (m) { store.put({ d: m[1], b: val }, 'tile:' + m[2]); cur.delete(); }
  });
  await idbEach('stations:', (key, val, cur, store) => { store.put({ d: key.slice(9), b: val }, 'stations'); cur.delete(); });
  await idbSet('tilesV2', 1);
}

// Coalesce simultaneous requests. Web Locks also cover the page and its
// worker: after waiting, read the local copy again before fetching.
const requests = new Map();
function once(key, load) {
  if (!requests.has(key)) requests.set(key, load().finally(() => requests.delete(key)));
  return requests.get(key);
}
export function mapLock(key, load) {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request('fog-explorer:' + key, load) : load();
}
export async function decodeMap(m, key, path, bytes, verifyOnly = false) {
  if (!(bytes instanceof Uint8Array)) throw new Error('Données absentes.');
  const digest = m?.sha256?.[path];
  if (digest && bytes[0] === 31 && bytes[1] === 139) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(hash, x => x.toString(16).padStart(2, '0')).join('') !== digest)
      throw new Error('Carte endommagée.');
    if (verifyOnly) return true;
  }
  const doc = await gunzipJSON(bytes);
  const valid = key === 'stations' ? Array.isArray(doc) && (m?.stations == null || doc.length === m.stations)
    : key === 'communes' ? Array.isArray(doc.c) && (!m?.communes ||
        (m.communes.n == null || doc.c.length === m.communes.n) && (!doc.date || doc.date === m.communes.date))
    : Array.isArray(doc.w) && Array.isArray(doc.h) && Array.isArray(doc.n);
  if (!valid) throw new Error('Format cartographique invalide.');
  return doc;
}

function saved(key, path, m, have) {
  const date = key === 'communes' ? m.communes.date : m.date;
  return once(mapVersion(m) + key, async () => {
    const st = have === undefined ? await idbGet(key) : have;
    const read = async record => {
      if (record?.d !== date) return null;
      try { return await decodeMap(m, key, path, record.b); } catch { return null; }
    };
    const cached = await read(st);
    if (cached) return { doc: cached, current: true };
    return mapLock(key, async () => {
      const latest = await idbGet(key);
      const other = await read(latest);
      if (other) return { doc: other, current: true };
      try {
        const response = await fetch(url('data/' + path), { cache: 'reload' });
        if (!response.ok) throw new Error('Données indisponibles (' + response.status + ').');
        const b = await bytesOf(response);
        const doc = await decodeMap(m, key, path, b);
        if (mapVersion(m) === mapVersion()) await idbSet(key, { d: date, b });
        return { doc, current: true };
      } catch (error) {
        // Never keep a damaged current file or mark an old one as up-to-date.
        if (st && st.d !== date) return { doc: await decodeMap(null, key, path, st.b), current: false };
        throw error;
      }
    });
  });
}

const tileMem = new Map();
async function tileData(key, m, have) {
  if (tileMem.has(key)) {
    const v = tileMem.get(key);
    tileMem.delete(key); tileMem.set(key, v);
    return v;
  }
  const v = await saved('tile:' + key, 't/' + key + '.json.gz', m, have);
  if (v.current && mapVersion(m) === mapVersion()) {
    tileMem.set(key, v);
    if (tileMem.size > 40) tileMem.delete(tileMem.keys().next().value);
  }
  return v;
}
// Only load Hong Kong streets on demand. A district download also serves
// walks contained in its bounds. Keep paths for routing and count roads separately.
export async function getWays(bbox, onProg = () => {}, code = null) {
  if (isHK) {
    const [s,w,n,e] = bbox;
    if (s < 22 || n > 22.65 || w < 113.7 || e > 114.55) throw Error('Choisis une zone à Hong Kong.');
    if (code) {
      const key = 'hk:network:' + code;
      return once(key, () => mapLock(key, async () => {
        const saved = await idbGet(key);
        if (saved && Date.now() - saved.t < 30 * 864e5) return saved.ways;
        try {
          const ways = slimWays(await fetchWays(bbox));
          if (!ways.length) throw Error('Aucune rue reçue.');
          await idbSet(key, { ways, t: Date.now() });
          return ways;
        } catch (err) {
          if (saved) return saved.ways;
          throw err;
        }
      }));
    }
    const districts = await loadCommunes();
    for (const f of districts) {
      const [a,b,c,d] = f.bbox;
      if (s<a || w<b || n>c || e>d) continue;
      const saved = await idbGet('hk:network:' + f.code);
      if (saved) return saved.ways.filter(way => way.geometry.some(p =>
        p && p.lat>=s-.002 && p.lat<=n+.002 && p.lon>=w-.002 && p.lon<=e+.002));
    }
    return getWaysOverpass(bbox, onProg);
  }
  const m = await getManifest();
  if (!m) return getWaysOverpass(bbox, onProg);
  const keys = regionalTiles(bbox, m);
  const need = keys.filter(k => !tileMem.has(k));
  const have = new Map((await idbGetMany(need.map(k => 'tile:' + k))).map((v, i) => [need[i], v ?? null]));
  let d = 0; onProg(0, keys.length);
  const tiles = await Promise.all(keys.map(async k => { const t = await tileData(k, m, have.get(k)); onProg(++d, keys.length); return t; }));
  const seen = new Set(), all = [];
  for (const t of tiles) for (const w of decodeTile(t.doc, bbox)) if (!seen.has(w.id)) { seen.add(w.id); all.push(w); }
  all.mapVersion = tiles.every(t => t.current) ? mapVersion(m) : 'older';
  return all;
}
export const regionalTiles = (bbox, m) => tilesFor(bbox, m.tileLat, m.tileLon).filter(k => m.tiles[k]);

// fallback when the published data is not there: live Overpass, by cells, 2 at a time
const CELL_DAYS = 30, cellMem = new Map();
const slimWays = ways => ways.map(w => ({ id: w.id, nodes: w.nodes, geometry: w.geometry.map(g => g && { lon: +g.lon.toFixed(6), lat: +g.lat.toFixed(6) }), tags: { highway: w.tags?.highway, name: w.tags?.name, width: w.tags?.width } }));
async function getCell(c) {
  if (cellMem.has(c.key)) return cellMem.get(c.key);
  const st = await idbGet('cell:' + c.key);
  if (st && Date.now() - st.t < CELL_DAYS * 864e5) { cellMem.set(c.key, st.ways); return st.ways; }
  return null;
}
async function getWaysOverpass(bbox, onProg = () => {}) {
  const cells = cellsFor(bbox), have = new Map(), missing = [];
  for (const c of cells) { const w = await getCell(c); if (w) have.set(c.key, w); else missing.push(c); }
  let done = cells.length - missing.length; onProg(done, cells.length);
  const worker = async () => {
    while (missing.length) {
      const c = missing.shift();
      const key = 'cell:' + c.key;
      const ways = await once(key, () => mapLock(key, async () => {
        const cached = await getCell(c);
        if (cached) return cached;
        const list = slimWays(await fetchWays(c.bbox));
        cellMem.set(c.key, list);
        await idbSet(key, { t: Date.now(), ways: list });
        return list;
      }));
      have.set(c.key, ways);
      onProg(++done, cells.length);
    }
  };
  await Promise.all([worker(), worker()]);
  const seen = new Set(), all = [];
  for (const ws of have.values()) for (const w of ws) if (!seen.has(w.id)) { seen.add(w.id); all.push(w); }
  return all;
}

// ---- stations (RER, Transilien, métro, tram) ----
let stationsAll = null;
export async function loadStations(bbox) {
  const m = await getManifest();
  if (!m) {
    const key = 'st:' + bbox.map(x => x.toFixed(2)).join(',');
    return once(key, () => mapLock(key, async () => {
      const c = await idbGet(key);
      if (c && Date.now() - c.t < 30 * 864e5) return c.list;
      const list = await fetchStations(bbox);
      await idbSet(key, { t: Date.now(), list });
      return list;
    }));
  }
  const stations = stationsAll || await saved('stations', 'stations.json.gz', m);
  if (stations.current && mapVersion(m) === mapVersion()) stationsAll = stations;
  const [s, w, n, e] = bbox, seen = new Map();
  for (const [name, lon, lat, kind] of stations.doc) {
    if (lat < s || lat > n || lon < w || lon > e) continue;
    const k = name + '|' + Math.round(lat * 200) + '|' + Math.round(lon * 200), prev = seen.get(k);
    if (!prev) seen.set(k, { name, lon, lat, kind }); else if (!prev.kind.includes(kind)) prev.kind += ', ' + kind;
  }
  return [...seen.values()];
}

// ---- commune limits ----
// File format (tools/build_communes.py): {"v":1,"date":…,"c":[[code, nom, codePostal, population, polygons]]}
// polygons = [[ring, …], …], each ring a flat list of integers in 1e-5 degrees, delta-encoded.
export const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ').trim();
function decodeCommunes(j) {
  return j.c.map(([code, nom, cp, pop, polys]) => {
    const coordinates = polys.map(rings => rings.map(r => {
      const out = new Array(r.length / 2); let x = 0, y = 0;
      for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; out[i / 2] = [x / 1e5, y / 1e5]; }
      return out;
    }));
    const geom = { type: 'MultiPolygon', coordinates };
    return { code, nom, cp: cp || '', pop: pop || 0, key: norm(nom), geom, bbox: geomBbox(geom) };
  });
}
const GEO = 'https://geo.api.gouv.fr/communes';
async function communesFromApi() { // only when the published file is missing
  const c = await idbGet('idfCommunes');
  let f = c && Date.now() - c.t < 90 * 864e5 ? c.f : null;
  if (!f) {
    const [a, b] = await Promise.all([
      fetch(`${GEO}?codeRegion=11&fields=nom,code&format=geojson&geometry=contour`).then(r => r.json()),
      fetch(`${GEO}?codeDepartement=75&type=arrondissement-municipal&fields=nom,code&format=geojson&geometry=contour`).then(r => r.json()),
    ]);
    f = [...a.features.filter(x => x.properties.code !== '75056'), ...(b.features || [])]
      .filter(x => x.geometry).map(x => ({ nom: x.properties.nom, code: x.properties.code, geom: x.geometry, bbox: geomBbox(x.geometry) }));
    idbSet('idfCommunes', { t: Date.now(), f });
  }
  return f.map(x => ({ cp: '', pop: 0, key: norm(x.nom), ...x }));
}
let communesP = null, byCode = null;
export function loadCommunes() {
  if (communesP) return communesP;
  if (isHK) {
    communesP = import('./hk.js').then(m => m.loadDistricts()).then(rows => {
      const list = rows.map(r => ({
        ...r, code:r.id, nom:r.name + ' · ' + r.zh, cp:'', pop:0,
        key:norm(r.name + ' ' + r.zh)
      }));
      byCode = new Map(list.map(f => [f.code, f]));
      return list;
    }).catch(err => { communesP=null; throw err; });
    return communesP;
  }
  const request = (async () => {
    const m = await getManifest();
    const file = m?.communes ? await saved('communes', 'communes.json.gz', m) : null;
    if (mapVersion(m) !== mapVersion()) return loadCommunes();
    let list = file ? decodeCommunes(file.doc) : await communesFromApi();
    if (historical) {
      const { splitCommunes } = await import('./former.js');
      list = splitCommunes(list, norm);
    }
    if (file && !file.current) for (const f of list) f.older = true;
    byCode = new Map(list.map(f => [f.code, f]));
    return list;
  })().catch(e => { if (communesP === request) communesP = null; throw e; });
  return communesP = request;
}
export const communeByCode = async code => { await loadCommunes(); return byCode.get(code) || null; };
export async function communeAt(lon, lat) {
  const list = await loadCommunes();
  return list.find(f => { const [s, w, n, e] = f.bbox; return lat >= s && lat <= n && lon >= w && lon <= e && inGeometry(lon, lat, f.geom); }) || null;
}
// name or postcode, accents and hyphens ignored; biggest communes first among equal matches
export async function searchCommunes(q, max = 8) {
  const list = await loadCommunes(), nq = norm(q);
  if (!nq) return [];
  const out = [];
  for (const f of list) {
    const i = f.key.indexOf(nq);
    const rank = i === 0 ? 0 : i > 0 && f.key[i - 1] === ' ' ? 1 : i > 0 ? 2 : f.cp.startsWith(nq) ? 1 : -1;
    if (rank >= 0) out.push({ f, rank });
  }
  return out.sort((a, b) => a.rank - b.rank || b.f.pop - a.f.pop || a.f.nom.localeCompare(b.f.nom, 'fr', { numeric: true })).slice(0, max).map(x => x.f);
}
