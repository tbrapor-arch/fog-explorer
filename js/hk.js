import { WORLD } from './fog.js';
import { geomBbox, inGeometry } from './streets.js';
import { idbGet, idbSet } from './store.js';

const revision = '6c84c3b884f8156da3f8fd97f46953f70b1e8226';
const source = 'https://raw.githubusercontent.com/southparkstan123/hong-kong-geojson/' + revision + '/hong-kong.json';
const names = { cw:'中西區', es:'東區', wc:'灣仔區', so:'南區', is:'離島區', sk:'西貢區', tp:'大埔區', no:'北區', yl:'元朗區', tm:'屯門區', tw:'荃灣區', st:'沙田區', kwt:'葵青區', ssp:'深水埗區', ytm:'油尖旺區', kc:'九龍城區', wts:'黃大仙區', kt:'觀塘區' };
const rad = Math.PI / 180;
const R = 6371.0088;
function ringArea(ring) {
  let a = 0;
  for (let i = 1; i < ring.length; i++) {
    const [x,y] = ring[i-1], [u,v] = ring[i];
    a += (u-x) * rad * (Math.sin(y*rad) + Math.sin(v*rad));
  }
  return Math.abs(a) * R * R / 2;
}

export function districts(doc) {
  const rows = doc.features.map(({ properties: { id, name }, geometry: g }) => {
    const coordinates = g.type === 'GeometryCollection' ? g.geometries.map(p => p.coordinates)
      : g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const geom = { type:'MultiPolygon', coordinates };
    const area = coordinates.reduce((sum, poly) => sum + ringArea(poly[0]) -
      poly.slice(1).reduce((a,r) => a + ringArea(r), 0), 0);
    if (!Object.hasOwn(names,id) || !(area > 0)) throw Error('District invalide');
    return { id, name, zh:names[id], geom, bbox:geomBbox(geom), area };
  });
  if (rows.length !== 18 || new Set(rows.map(r => r.id)).size !== 18) throw Error('Carte incomplète');
  return rows;
}

export async function loadDistricts() {
  const key = 'hk:limits:' + revision;
  const cached = await idbGet(key);
  if (cached) return cached;
  const res = await fetch(source, { referrerPolicy:'no-referrer', signal:AbortSignal.timeout(30000) });
  if (!res.ok) throw Error('Carte indisponible');
  const rows = districts(await res.json());
  await idbSet(key, rows);
  return rows;
}

// Count every set bit once, at the pixel centre, with Mercator scale per row.
export function coverage(rows, fog) {
  const totals = {};
  if (!fog) return totals;
  const lat = y => Math.atan(Math.sinh(Math.PI * (1 - 2*y/WORLD))) / rad;
  const lon = x => x/WORLD*360 - 180;
  for (const [key, bits] of fog.blocks) {
    const x = Math.floor(key/65536)*64, y = (key%65536)*64;
    const left = lon(x), right = lon(x+64);
    if (right < 113.7 || left > 114.6) continue;
    const top = lat(y), bottom = lat(y+64);
    const candidates = rows.filter(({bbox:[s,w,n,e]}) => right >= w && left <= e && top >= s && bottom <= n);
    if (!candidates.length) continue;
    for (let j=0; j<64; j++) {
      const b = lat(y+j+0.5), area = (2*Math.PI*R*Math.cos(b*rad)/WORLD)**2;
      for (let i=0; i<64; i++) {
        if (!(bits[j*8+(i>>3)] & (128>>(i&7)))) continue;
        const a = lon(x+i+0.5);
        for (const d of candidates) {
          if (!inGeometry(a,b,d.geom)) continue;
          totals[d.id] = (totals[d.id] || 0) + area;
          break;
        }
      }
    }
  }
  return totals;
}

