import { WORLD } from './fog.js';
import { geomBbox, inGeometry, km, fetchWays, buildNetwork, summarize } from './streets.js';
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

async function load() {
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

export async function districtRoads({ district:d, radius }, fog) {
  const key = 'hk:roads:' + revision + ':' + d.id;
  let ways = await idbGet(key);
  if (!ways) {
    ways = await fetchWays(d.bbox, true);
    if (!ways.length) throw Error('Aucune rue reçue');
    await idbSet(key, ways);
  }
  const net = buildNetwork(ways, fog, { radius });
  return summarize(net, s => {
    const a=net.nodes.get(s.a), b=net.nodes.get(s.b);
    return inGeometry((a[0]+b[0])/2, (a[1]+b[1])/2, d.geom);
  }).roads;
}

const fmt = (n, digits=4) => n.toLocaleString('fr-FR',{maximumFractionDigits:digits});
const pct = (n,t) => !t ? '—' : n && n/t < 0.000001 ? '&lt; 0,0001 %' : fmt(n/t*100)+' %';

export function initHK({ $, map, sheet, rpc, esc, setHead }, state, showTab) {
  const panel = $('#hkPanel'), layer = L.featureGroup();
  let rows, previous, epoch=0, selected, traces, tolerance, busy, error;
  const roads = new Map();
  function leave() {
    epoch++;
    layer.remove();
    if (previous) map.setView(previous.center,previous.zoom,{animate:false});
    previous = null;
  }
  function draw(refit=true) {
    layer.clearLayers();
    const d = selected, list = d ? [d] : rows;
    const total = rows.reduce((a,r)=>a+r.done,0);
    const area = rows.reduce((a,r)=>a+r.area,0);
    const count = rows.filter(r=>r.done>0).length;
    setHead('hk',d ? d.name : 'Hong Kong',d ? d.zh : count+' / 18 districts');
    for (const r of list) {
      L.geoJSON(r.geom,{pane:'conq',bubblingMouseEvents:false,
        style:{color:r.done?'#008561':'#667584',weight:1.6,fillOpacity:r.done?0.21:0.06}
      }).on('click',()=>{selected=r;draw();sheet.sheetOpen();}).addTo(layer);
    }
    if (refit) sheet.fit(layer.getBounds());
    const road = r => {
      const v=roads.get(r.id);
      return v ? km(v.done)+' sur '+km(v.total)+' · '+pct(v.done,v.total) : '';
    };
    const complete = roads.size===18;
    const sums = [...roads.values()].reduce((a,v)=>({done:a.done+v.done,total:a.total+v.total}),{done:0,total:0});
    panel.innerHTML = (d ? '<button class="btn small" id="hkBack">← Hong Kong</button>' : '') +
      `<h3>${d ? esc(d.name)+' · '+d.zh : 'Hong Kong 香港 · '+count+'/18 districts'}</h3>
      <div class="stat"><div class="big">${fmt(d?d.done:total,5)}<small>km² explorés</small></div>
      <div class="muted small">${pct(d?d.done:total,d?d.area:area)} du territoire${d?' · '+pct(d.done,total)+' de ton exploration à Hong Kong':''}</div></div>
      ${!state.fog?'<button class="btn" id="hkImport">Charger mes traces</button>':''}
      ${d ? `<h3>Rues parcourues</h3><div>${road(d)}</div>
        ${!roads.has(d.id)?'<button id="hkCalc" class="btn small">Calculer les rues du district</button>':''}`
        : `${roads.size?'<p class="muted small">Rues · '+km(sums.done)+' · '+(complete?pct(sums.done,sums.total):roads.size+'/18 districts calculés')+'</p>':''}
        <h3>Districts · couverture locale</h3>
        ${rows.map((r,i)=>`<button class="hkRow" data-i="${i}"><strong>${esc(r.name)} · ${r.zh}</strong><b>${pct(r.done,r.area)}</b>
        <span>${r.done?fmt(r.done,5)+' km² · '+pct(r.done,total)+' de ton exploration':'À découvrir'}${road(r)?'<br>Rues · '+road(r):''}</span></button>`).join('')}`}
      <p class="muted small">${busy?'Calcul en cours · '+esc(busy.name)+'…':esc(error||'')}</p>
      <p class="muted small">Surfaces estimées sur les contours de <a href="https://github.com/southparkstan123/hong-kong-geojson" target="_blank" rel="noopener">Hong Kong GeoJSON</a> (${fmt(area,0)} km²). Les limites peuvent différer de Fog of World. Rues © OpenStreetMap, téléchargées par district. Tes traces restent sur cet appareil.</p>`;
    panel.querySelectorAll('[data-i]').forEach(b=>b.onclick=()=>{selected=rows[+b.dataset.i];draw();});
    if ($('#hkImport')) $('#hkImport').onclick=()=>showTab('data');
    if ($('#hkBack')) $('#hkBack').onclick=()=>{selected=null;draw();};
    const calc=$('#hkCalc');
    if (calc) {
      calc.disabled=!!busy || !state.fog;
      calc.onclick=async()=>{
        busy=d; error=''; draw(false);
        const snapshot=traces, radius=tolerance;
        try {
          const result=await rpc('hkRoads',{district:d,radius});
          if (snapshot===traces && radius===tolerance) roads.set(d.id,result);
        } catch { error='Rues indisponibles. Réessaie avec du réseau.'; }
        finally { busy=null; if (state.curTab==='hk' && rows) draw(false); }
      };
    }
  }
  async function open() {
    const token=++epoch;
    previous ||= {center:map.getCenter(),zoom:map.getZoom()};
    if (traces!==state.fog || tolerance!==state.radius) roads.clear();
    traces=state.fog; tolerance=state.radius;
    selected=null; error=''; rows=null;
    layer.clearLayers().addTo(map);
    panel.textContent='Chargement des 18 districts…';
    try {
      const data=await load();
      if (token!==epoch) return;
      const stats=traces ? await rpc('hkCoverage',data) : {};
      if (token!==epoch) return;
      rows=data.map(r=>({...r,done:stats[r.id]||0})).sort((a,b)=>b.done-a.done || a.name.localeCompare(b.name));
      draw();
    } catch {
      if (token!==epoch) return;
      panel.innerHTML='<p>Carte de Hong Kong indisponible. Une connexion est nécessaire au premier chargement.</p><button class="btn">Réessayer</button>';
      panel.querySelector('button').onclick=open;
    }
  }
  return {open,leave};
}
