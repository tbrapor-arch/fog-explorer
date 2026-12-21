import { changes, initJournal } from './journal.js';
import { paintFog } from './paintFog.js';
import { initOffline } from './offline.js';
import { initWorker } from './initWorker.js';
import { initLocation } from './initLocation.js';
import { initSheet } from './initSheet.js';
import { FogMap } from './fog.js';
import { configureStats, km, percentText } from './streets.js';
import { initRoutingUI } from './routingUI.js';
import { initHistory } from './history.js';
import { initSync } from './sync.js';
import { initConquest } from './conquest.js';
import { idbGet, saveTraces, wipeAll, ls } from './store.js';
import * as dbx from './dropbox.js';
import * as data from './data.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const phone = () => matchMedia('(max-width: 819px)').matches;

let fog = null, fogMeta = null, wiping = false;
let radius = +(ls.get('tol') || 2);

const hk = ls.get('region') === 'hk';
const former = !hk && ls.get('formerIDF') === '1';
data.setRegion(hk, former);
$('#formerField').hidden = hk;
const division = $('#former');
division.value = former ? '1' : '0';
division.onchange = () => {
  if (sync.importing || wiping) {
    toast("Attends la fin de l’import ou de l’effacement.", true);
  } else {
    ls.set('formerIDF', division.value);
    if (ls.get('formerIDF') === division.value) return location.reload();
    toast('Impossible de mémoriser le découpage.', true);
  }
  division.value = former ? '1' : '0';
};
const region = $('#region');
region.value = hk ? 'hk' : 'idf';
region.onchange = () => {
  if (sync.importing || wiping) {
    region.value = hk ? 'hk' : 'idf';
    toast("Attends la fin de l’import ou de l’effacement.", true);
    return;
  }
  ls.set('region', region.value);
  if (ls.get('region') === region.value) location.reload();
  else toast('Impossible de mémoriser la région.', true);
};
if (hk) {
  $('[data-tab="commune"] span').textContent = 'District';
  $('[data-tab="idf"] span').textContent = 'Hong Kong';
  $('label[for="communeQ"]').textContent = 'District';
  $('#communeQ').placeholder = 'Wan Chai, 灣仔…';
  $('#communeHere').title = 'District où je suis';
  $('#idfBtn').title = 'Carte des districts';
  $('#modeCom').textContent = 'Cocher un district';
  $('#comName').parentElement.firstChild.textContent = 'District à cocher · ';
  $('#comName').textContent = 'aucun';
  $('#idfMaps').hidden = true;
  $('#region').parentElement.querySelector('small').textContent =
    'À Hong Kong, les rues et les stations sont téléchargées à la demande. Tes traces restent sur cet appareil.';
  const titles = $$('[data-pane="idf"] h3');
  titles[0].textContent = 'Mes districts';
  titles.at(-1).textContent = 'Les 18 districts · % des rues';
  $('#conquestBtn').textContent = 'Afficher la carte des districts';
  $('#comTable p').textContent = 'La liste apparaît avec la carte des districts.';
}
const settings = hk ? '' : ls.get('idfCalculation') || '';
const options = { paths:settings.includes('P'), sites:settings.includes('C'), old:former };
configureStats(options);
$('#idfCalc').hidden = hk;
$('#calcPaths').checked = options.paths;
$('#calcSites').checked = options.sites;
$('#applyCalc').onclick = () => {
  const button = $('#applyCalc'), status = $('#calcStatus');
  const next = ($('#calcPaths').checked?'P':'') + ($('#calcSites').checked?'C':'');
  if (next === settings) { status.textContent = 'Réglages déjà appliqués.'; return; }
  button.disabled = true;
  try {
    if (sync.importing || wiping) throw Error('Attends la fin de l’import ou de l’effacement.');
    ls.set('idfCalculation',next);
    if ((ls.get('idfCalculation') || '') !== next) throw Error('Enregistrement impossible.');
    location.reload();
  } catch (e) { status.textContent = e.message; button.disabled = false; }
};
const { rpc } = initWorker(hk, former, options);

// ---------------- map ----------------
const map = L.map('map', { zoomControl: false, preferCanvas: true, attributionControl: true, zoomSnap: 0.25, zoomDelta: 0.5 }).setView(hk ? [22.32,114.17] : [48.8566, 2.3522], hk ? 11 : 12);
if (matchMedia('(pointer: fine)').matches) L.control.zoom({ position: 'bottomright' }).addTo(map);
window.__map = map; // handy for debugging from the console
let base, baseLabels;
const BASES = {
  epure: () => ({ url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', subdomains: '', native: 16,
    labels: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', plain: true,
    attribution: 'Fond &copy; Esri, HERE, Garmin, &copy; contributeurs <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }),
  osmfr: () => ({ url: 'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', subdomains: 'abc',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · OSM France' }),
  osm: () => ({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', subdomains: '',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }),
};
function setBase() {
  if (base) base.remove(); if (baseLabels) baseLabels.remove(); baseLabels = null;
  const b = (BASES[ls.get('base')] || BASES.epure)();
  base = L.tileLayer(b.url, { maxZoom: 19, maxNativeZoom: b.native || 19, subdomains: b.subdomains, referrerPolicy: 'strict-origin', attribution: b.attribution, className: b.plain ? 'paper' : 'basemap' }).addTo(map);
  base.bringToBack();
  if (b.labels) {
    if (!map.getPane('labels')) { map.createPane('labels').style.zIndex = 450; map.getPane('labels').style.pointerEvents = 'none'; }
    baseLabels = L.tileLayer(b.labels, { pane: 'labels', maxZoom: 19, maxNativeZoom: b.native || 19, referrerPolicy: 'strict-origin', className: 'paper' }).addTo(map);
  }
}
setBase();

let fogStyle = ls.get('fogStyle2') || 'traits';
const FogLayer = L.GridLayer.extend({ createTile(c) { return paintFog(c, fog, null, 0, fogStyle); } });
const fogLayer = new FogLayer({ maxZoom: 19, zIndex: 300, opacity: fogStyle === 'brume' ? 1 : 0.7 }).addTo(map);
const streetsLayer = L.layerGroup().addTo(map);
const outlineLayer = L.layerGroup().addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const markerLayer = L.layerGroup().addTo(map);
const hlLayer = L.layerGroup().addTo(map);

const sheet = initSheet({ map, $, phone });
const { setSheet, sheetPeek, sheetOpen, fit } = sheet;

// ---------------- ui helpers ----------------
function chip(text, state = '') { $('#chipText').textContent = text; $('#chip').className = 'chip ' + state; $('#busyBar').hidden = state !== 'busy'; }
$('#chip').onclick = () => showTab('data');
let toastT;
function toast(msg, err = false, action) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  if (action) { const b = document.createElement('button'); b.textContent = action.label; b.onclick = action.fn; t.append(b); }
  clearTimeout(toastT); if (!action) toastT = setTimeout(() => (t.hidden = true), err ? 7000 : 3500);
}
const fmtWhen = d => new Date(d).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function fogStatus(meta = fogMeta) {
  if (!fog) { chip('Aucune trace chargée'); $('#dataStatus').textContent = 'Aucune trace. Charge un snapshot ou connecte Dropbox.'; return; }
  const d = meta?.date ? fmtWhen(meta.date) : '';
  chip(d ? 'Traces du ' + d : 'Traces chargées', 'ok');
  $('#dataStatus').textContent = `${fog.countPixels().toLocaleString('fr-FR')} pixels explorés (≈ ${(fog.countPixels() * 40 / 1e6).toFixed(1)} km²) · source : ${meta?.source || '?'}${d ? ' · ' + d : ''}`;
}
async function setFog(f, meta, cache) {
  const diff = changes(fog,f);
  const id = diff.length ? crypto.randomUUID() : fogMeta?.journalId;
  const job = diff.length ? {id,prev:fogMeta?.journalId,date:Date.now(),radius,hk,diff} : null;
  meta = {...meta,journalId:id};
  const ser = f.serialize();
  try { await saveTraces({ ...ser, meta }, cache, job); }
  catch { throw new Error("Impossible d’enregistrer les traces. Vérifie l’espace disponible sur cet appareil."); }
  if (job) journal.stop();
  clearRoute();
  fog = f; fogMeta = meta; conquest.reset(false); netRes = null; areaRes = null;
  // Only this fresh serialization can be detached. On startup the displayed
  // FogMap shares its bytes with IndexedDB's returned object and needs them.
  await rpc('setFog', ser, null, [ser.keys.buffer, ser.data.buffer]);
  fogLayer.redraw(); fogStatus();
  if (job) journal.run(job);
  if (current) analyze(current, false);
  if (conquest.active) showConquest();
}

// tabs. Each tab shows only its own layers on the map, with its own legend and its own headline.
let curTab = 'commune';
const legendFor = {}, heads = { commune: [hk ? 'District' : 'Commune', ''], route: ['Itinéraire', ''], idf: [hk ? 'Hong Kong' : 'Île-de-France', ''], data: ['Données et réglages', ''] };
function setHead(tab, title, sub = '') { heads[tab] = [title, sub]; if (tab === curTab) { $('#hTitle').textContent = title; $('#hSub').textContent = sub; } }
function setLegend(tab, html) { if (html !== undefined) legendFor[tab] = html; if (tab !== curTab) return; const h = legendFor[curTab]; $('#legend').hidden = !h; if (h) $('#legend').innerHTML = h; }
function tabLayers() {
  const want = {
    commune: [streetsLayer, outlineLayer, hlLayer],
    route: [routeLayer, markerLayer],
    idf: [conquestLayer, netFogLayer, netLayer, limitsLayer, restFogLayer, areaFogLayer, areaLayer],
    data: [],
  }[curTab] || [];
  // while an enclosed area is shown, it is drawn alone: no conquest colours, no other traces
  const alone = curTab === 'idf' && areaOn;
  const all = [streetsLayer, outlineLayer, hlLayer, routeLayer, markerLayer, conquestLayer, netFogLayer, netLayer, limitsLayer, restFogLayer, areaFogLayer, areaLayer];
  for (const l of all) {
    const on = want.includes(l) && (l === conquestLayer ? conquest.active && !areaOn : l === netFogLayer || l === netLayer ? netOn : l === limitsLayer || l === restFogLayer || l === areaFogLayer || l === areaLayer ? areaOn : true);
    if (on && !map.hasLayer(l)) map.addLayer(l); else if (!on && map.hasLayer(l)) map.removeLayer(l);
  }
  if (alone === map.hasLayer(fogLayer)) alone ? map.removeLayer(fogLayer) : map.addLayer(fogLayer);
  setLegend(curTab);
  $('#idfBtn').setAttribute('aria-pressed', curTab === 'idf' && conquest.active);
}
let offlineReady = false;
function selectTab(t) {
  if (curTab === 'route' && t !== curTab) cancelChoice();
  curTab = t;
  $$('.nav button').forEach(x => x.setAttribute('aria-selected', x.dataset.tab === t));
  $$('.pane').forEach(p => (p.hidden = p.dataset.pane !== t));
  setHead(t, ...heads[t]);
  tabLayers();
  // Checking the whole region reads hundreds of local files. Defer that
  // pass until the user actually opens the data panel.
  if (t === 'data' && !hk && !offlineReady) {
    initOffline({ data, $, toast, locate, padBbox });
    offlineReady = true;
  }
  if (t === 'idf' && (fog || hk) && !conquest.active) showConquest();
}
const showTab = t => { selectTab(t); sheetOpen(); };
$$('.nav button').forEach(b => b.onclick = () => { if (curTab === b.dataset.tab && phone()) setSheet(sheet.at === 'peek' ? 'half' : 'peek'); else showTab(b.dataset.tab); });

// ---------------- commune analysis ----------------
let current = null; // { name, code?, geom?, bbox }
let anaTok = 0, analysis;
const progTxt = (what, d, t) => t > 1 && d < t ? `${what} : ${d}/${t}…` : `${what}…`;
let greenRoads = false, greenPaths = false;
const legendStreets = $('#legend').innerHTML;
const roadsOnly = $('#legend').cloneNode(true);
roadsOnly.querySelector('.sw.path').closest('span').remove();
const pathLayer = L.layerGroup();
const showPaths = $('#showPaths');
showPaths.checked = ls.get('showPaths') !== '0';
function updatePaths() {
  if (showPaths.checked) streetsLayer.addLayer(pathLayer);
  else streetsLayer.removeLayer(pathLayer);
  const green = greenRoads || (showPaths.checked && greenPaths);
  setLegend('commune', (showPaths.checked ? legendStreets : roadsOnly.innerHTML) +
    (green ? '<span><i class="sw" style="border-color:#8bcf72"></i>cimetière</span>' : ''));
}
showPaths.onchange = () => {
  ls.set('showPaths', showPaths.checked ? '1' : '0');
  if (legendFor.commune) updatePaths();
};

function drawStreets(lines) {
  streetsLayer.clearLayers();
  pathLayer.clearLayers();
  const cNew = css('--new'), cDone = css('--done'), o = { interactive: false, smoothFactor: 0.3, lineCap: 'butt' };
  greenRoads = !!lines.green.length;
  greenPaths = !!lines.greenPath.length;
  const green = { ...o, color: '#8bcf72', weight: 3.5, opacity: .98 };
  if (greenRoads) L.polyline(lines.green, green).addTo(streetsLayer);
  if (greenPaths) L.polyline(lines.greenPath, { ...green, weight: 2.5, dashArray: '5 5' }).addTo(pathLayer);
  if (lines.done.length) L.polyline(lines.done, { ...o, color: cDone, weight: 3.5, opacity: .95 }).addTo(streetsLayer);
  if (lines.donePath.length) L.polyline(lines.donePath, { ...o, color: cDone, weight: 2.5, opacity: .95, dashArray: '5 5' }).addTo(pathLayer);
  if (lines.path.length) L.polyline(lines.path, { ...o, color: cNew, weight: 2.5, opacity: .95, dashArray: '5 5' }).addTo(pathLayer);
  if (lines.road.length) L.polyline(lines.road, { ...o, color: cNew, weight: 3.5, opacity: .95 }).addTo(streetsLayer);
  updatePaths();
}

async function analyze(area, fitView = true) {
  if (routing.mode === 'com' && current !== area) clearRoute();
  analysis?.abort();
  analysis = new AbortController();
  current = area; const tok = ++anaTok;
  const out = $('#communeOut');
  setHead('commune', area.name[0].toUpperCase() + area.name.slice(1));
  outlineLayer.clearLayers(); hlLayer.clearLayers();
  if (area.geom) {
    const gj = L.geoJSON(area.geom, { style: { color: css('--fg'), weight: 2, opacity: .7, fill: false, dashArray: '6 4' }, interactive: false }).addTo(outlineLayer);
    if (fitView) fit(gj.getBounds());
  }
  if (routing.mode === 'com') $('#comName').textContent = area.geom ? area.name : "aucun choix";
  if (!fog) { out.innerHTML = `<div class="empty"><b>Il manque tes traces.</b> Va dans Données pour charger ton snapshot ou connecter Dropbox.</div>`; return; }
  out.innerHTML = '<div class="skel" style="height:58px"></div><div class="skel" style="height:40px"></div><div class="skel" style="height:62px"></div>';
  chip('Rues de ' + area.name + '…', 'busy');
  try {
    const r = await rpc('analyze', { code: area.code, bbox: area.bbox, geom: area.geom || null, radius }, (d, t) => chip(progTxt('Téléchargement des rues', d, t), 'busy'), [], analysis.signal);
    if (tok !== anaTok) return;
    drawStreets(r.lines);
    renderStats(area, r);
    if (area.code) savePct(area.code, { version: area.older ? 'older' : r.version, p: r.roads.total ? r.roads.done / r.roads.total : 0, fin: r.finished, n: r.streets, km: r.roads.total });
  } catch (e) { if (tok !== anaTok) return; out.innerHTML = `<div class="empty"><b>Impossible d'analyser ${esc(area.name)}.</b> ${esc(e.message)}</div>`; }
  fogStatus();
}

function renderStats(area, r) {
  const rd = r.roads, p = rd.total ? rd.done / rd.total : 0, P = percentText(p), lv = levelFromPct(p, true);
  const nx = lv < 5 ? Math.max(lv + 1, 2) : 0, need = nx ? Math.max(0, LEVEL_MIN[nx] * rd.total - rd.done) : 0;
  const next = !rd.total ? '' : nx
    ? `<p class="next">Encore <b>${km(need)}</b> supplémentaires pour passer « ${LEVELS[nx]} ».</p>`
    : p < 1 ? `<p class="next">Encore <b>${km(rd.total - rd.done)}</b> pour atteindre 100 %.</p>`
    : `<p class="next">${hk ? 'District terminé.' : 'Commune finie.'} Tout le réseau sélectionné est couvert.</p>`;
  $('#communeOut').innerHTML = `
    <div class="hero">
      <div class="pc">${P}<i>%</i></div>
      <div class="lv">${lvDot(lv)}${LEVELS[lv]}</div>
      <div class="km">${km(rd.done)} faits sur ${km(rd.total)} de rues${options.paths ? " et chemins" : ""}</div>
    </div>
    <div class="ladder" aria-hidden="true">
      <div class="track"><i style="width:${Math.min(100, p * 100)}%"></i></div>
      ${[2, 3, 4, 5].map(i => `<span class="tick" style="left:${LEVEL_MIN[i] * 100}%"></span><span class="lab${i === lv ? ' on' : ''}" style="left:${LEVEL_MIN[i] * 100}%">${LEVELS[i]}</span>`).join('')}
    </div>
    ${next}
    ${r.cemeteryRoads || r.cemeteryPaths ? `<p class="muted small">Allées de cimetières hors calcul · ${[r.cemeteryRoads ? km(r.cemeteryRoads)+' de rues' : '', r.cemeteryPaths ? km(r.cemeteryPaths)+' de chemins' : ''].filter(Boolean).join(' et ')}. Le vert clair indique les portions inexplorées.</p>` : ''}
    ${rd.total ? `<details class="todo"><summary>Comparer avec l’ancien calcul</summary>
      <p class="muted small">Sur les mêmes traces · ${percentText(r.formerDone/rd.total)} % → ${P} %<br>
      ${km(r.formerDone)} avec les anciens seuils · ${km(rd.done)} au prorata</p></details>` : ''}
    <div class="facts">
      <div><b>${r.finished}<small> / ${r.streets}</small></b><span>rues finies</span></div>
      <div><b>${r.virgin}</b><span>rues jamais foulées</span></div>
      <div><b>${r.paths.total ? percentText(r.paths.done/r.paths.total) : '0'}<small> %</small></b><span>des chemins et allées</span></div>
    </div>
    ${area.geom ? `<button id="toCom" class="btn primary">Itinéraire pour cocher ${esc(area.name)}</button>` : ''}
    <details class="todo"><summary>Rues à finir (${r.todoCount})</summary>
    <ul class="list" id="todo">${r.todo.map((e, i) => `
      <li data-i="${i}"><span class="n">${esc(e.name)}</span><span class="v">${km(e.left)}</span>
      <span class="s">${e.done === 0 ? 'jamais parcourue' : percentText(e.done/e.total) + ' % faite'} · ${km(e.total)} au total</span></li>`).join('')}</ul>
    ${r.todoCount > r.todo.length ? `<p class="muted small" style="padding:8px 0">Les ${r.todo.length} plus longues sont listées.</p>` : ''}</details>`;
  setHead('commune', area.name[0].toUpperCase() + area.name.slice(1), `${P} % · ${LEVELS[lv]}`);
  $('#toCom')?.addEventListener('click', () => { showTab('route'); setMode('com'); });
  $$('#todo li').forEach(li => li.onclick = () => {
    const e = r.todo[+li.dataset.i]; hlLayer.clearLayers();
    const pl = L.polyline(e.lines, { color: css('--fg'), weight: 8, opacity: .35, interactive: false }).addTo(hlLayer);
    sheetPeek(); setHead('commune', e.name, `reste ${km(e.left)}`);
    fit(pl.getBounds(), 17);
  });
}

// ---- biggest uninterrupted network ----
map.createPane('net').style.zIndex = 420;
const netLayer = L.layerGroup();
const NetFog = L.GridLayer.extend({ createTile(c) { return paintFog(c, netFog, '#7b3fe4'); } });
let netFog = null, netRes = null, netOn = false;
const netFogLayer = new NetFog({ pane: 'net', maxZoom: 19, opacity: 0.85 });
const netReset = () => { $('#netOut').innerHTML = '<button id="netBtn" class="btn">Calculer mon plus grand réseau</button>'; $('#netBtn').onclick = () => showNetwork(); };
async function showNetwork(i = 0) {
  if (!fog) { toast("Charge d'abord tes traces (onglet Données).", true); return; }
  if (!netRes) {
    $('#netOut').innerHTML = '<p class="muted"><span class="spin"></span> Analyse de tes traces…</p>';
    try { netRes = await rpc('network'); } catch (e) { netReset(); toast(e.message, true); return; }
  }
  const c = netRes?.comps[i];
  if (!c) { $('#netOut').innerHTML = '<p class="muted">Pas assez de traces.</p>'; return; }
  c.fog ||= FogMap.deserialize(c.map);
  if (areaOn) { areaOn = false; areaReset(); }
  setLegend('idf', '<span><i class="sq" style="background:#7b3fe4"></i>ce réseau</span><span><i class="sq" style="background:#2b7fd4"></i>le reste de tes traces</span>');
  netFog = c.fog; netOn = true; netLayer.clearLayers(); tabLayers(); netFogLayer.redraw();
  const A = [c.a[1], c.a[0]], B = [c.b[1], c.b[0]];
  L.polyline([A, B], { pane: 'net', color: '#7b3fe4', weight: 3, dashArray: '8 6', interactive: false }).addTo(netLayer);
  for (const p of [A, B]) L.circleMarker(p, { pane: 'net', radius: 7, color: '#fff', weight: 3, fillColor: '#7b3fe4', fillOpacity: 1 }).addTo(netLayer);
  L.marker([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], { pane: 'net', interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="rlab on">${km(c.dist)} à vol d'oiseau</span>` }) }).addTo(netLayer);
  fit(L.latLngBounds([A, B]).pad(0.15));
  const [na, nb] = await Promise.all([data.communeAt(...c.a), data.communeAt(...c.b)]).then(x => x.map(f => f?.nom), () => []);
  const km2 = c.pixels * 40 / 1e6;
  $('#netOut').innerHTML = `
    <div class="stat">
      <div class="big">${km(c.dist)}<small>à vol d'oiseau${na && nb ? `, de ${esc(na)} à ${esc(nb)}` : ''}</small></div>
      <div class="kv"><span>${km2.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} km² explorés d'un seul tenant</span><span>${Math.round(c.share * 100)} % de tout ce que tu as exploré</span></div>
      <div class="kv"><span>${netRes.pieces} morceaux séparés au total</span><span>${idfLabel(c.idf)}</span></div>
    </div>
    <div class="row wrap">${netRes.comps.slice(0, 5).map((x, j) => `<button class="btn small ${j === i ? 'primary' : ''}" data-net="${j}">${j === 0 ? 'Le plus étendu' : '#' + (j + 1)} · ${km(x.dist)}${flag(x.idf)}</button>`).join('')}
    <button id="netHide" class="btn small ghost">Masquer</button></div>
    <p class="muted small">Un réseau = des zones explorées reliées sans interruption. Une coupure GPS de moins de ~12 m ne casse pas le réseau. Classés par distance à vol d'oiseau.</p>`;
  $$('[data-net]').forEach(b => b.onclick = () => showNetwork(+b.dataset.net));
  $('#netHide').onclick = () => { netOn = false; tabLayers(); if (conquest.active) drawConquest(); else setLegend('idf', ''); netReset(); };
}
$('#netBtn').onclick = () => showNetwork();
// trips outside Île-de-France stay in the lists, with a discreet flag
const idfLabel = v => v === 'out' ? 'hors région' : v === 'part' ? 'en partie hors région' : '';
const flag = v => v === 'out' || v === 'part' ? ` <small class="flag">${v === 'out' ? 'hors région' : 'en partie hors région'}</small>` : '';

// ---- biggest area fully encircled by your traces: its frontier, your traces inside ----
// Drawn alone (see tabLayers): commune limits as thin grey lines, no conquest colours; the traces
// outside the frontier stay as pale pink hairlines, a little finer than the ones inside.
const AREA = '#7b3fe4', REST = '#e3a3c4';
const areaLayer = L.layerGroup(), limitsLayer = L.layerGroup();
const AreaFog = L.GridLayer.extend({ createTile(c) { return this.options.rest ? paintFog(c, fog, REST, .75) : paintFog(c, areaFog, AREA, 1); } });
let areaFog = null, areaRes = null, areaOn = false;
const restFogLayer = new AreaFog({ pane: 'net', maxZoom: 19, opacity: 0.9, zIndex: 1, rest: true });
const areaFogLayer = new AreaFog({ pane: 'net', maxZoom: 19, opacity: 0.9, zIndex: 2 });
const fmtArea = m2 => m2 >= 1e6 ? (m2 / 1e6).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' km²'
  : (m2 / 1e4).toLocaleString('fr-FR', { maximumFractionDigits: m2 < 1e5 ? 1 : 0 }) + ' ha';
const llBounds = b => L.latLngBounds([[b[1], b[0]], [b[3], b[2]]]);
const areaLegend = () => setLegend('idf', `<span><i class="sw ink"></i>frontière de l'aire</span><span><i class="sw hair"></i>tes traces dedans</span><span><i class="sw rest"></i>tes traces dehors</span>`);
// commune limits only, to find your way; skipped if the limits can't be read
async function drawLimits() {
  if (limitsLayer.getLayers().length) return;
  const feats = conquest.features || await data.loadCommunes().catch(() => null);
  if (!feats || limitsLayer.getLayers().length) return;
  const polys = []; for (const f of feats) if (f.geom.type === 'Polygon') polys.push(f.geom.coordinates); else polys.push(...f.geom.coordinates);
  L.geoJSON({ type: 'MultiPolygon', coordinates: polys }, { pane: 'conq', renderer: conqRenderer, interactive: false, style: { color: css('--muted'), weight: .6, opacity: .45, fill: false } }).addTo(limitsLayer);
}
const areaReset = () => { $('#areaOut').innerHTML = '<button id="areaBtn" class="btn">Calculer ma plus grosse aire entourée</button>'; $('#areaBtn').onclick = () => showArea(); };
function hideArea() { areaOn = false; areaLayer.clearLayers(); tabLayers(); if (conquest.active) drawConquest(); else setLegend('idf', ''); areaReset(); }
async function showArea(i = 0) {
  if (!fog) { toast("Charge d'abord tes traces (onglet Données).", true); return; }
  if (!areaRes) {
    $('#areaOut').innerHTML = '<p class="muted"><span class="spin"></span> Analyse de tes traces…</p>';
    try { areaRes = await rpc('enclosed'); } catch (e) { areaReset(); toast(e.message, true); return; }
  }
  const c = areaRes?.comps[i];
  if (!c) { $('#areaOut').innerHTML = '<p class="muted">Aucune boucle fermée dans tes traces pour l\'instant.</p>'; return; }
  c.fog ||= FogMap.deserialize(c.map);
  if (netOn) { netOn = false; netReset(); }
  areaLegend();
  areaFog = c.fog; areaOn = true; areaLayer.clearLayers(); tabLayers(); restFogLayer.redraw(); areaFogLayer.redraw(); drawLimits();
  const ink = css('--fg');
  for (const r of c.frontier) L.polygon(r, { pane: 'net', color: ink, weight: 2.75, lineJoin: 'round', lineCap: 'round', fill: false, interactive: false }).addTo(areaLayer);
  fit(llBounds(c.bbox).pad(0.1));
  const nm = await data.communeAt((c.bbox[0] + c.bbox[2]) / 2, (c.bbox[1] + c.bbox[3]) / 2).then(f => f?.nom, () => null);
  const s = c.pockets > 1 ? 's' : '';
  $('#areaOut').innerHTML = `
    <div class="stat">
      <div class="big">${fmtArea(c.enclosed)}<small>entourés par tes traces${nm ? `, autour de ${esc(nm)}` : ''}</small></div>
      <div class="kv"><span>${c.pockets ? `dont ${fmtArea(c.fogged)} encore dans le brouillard, en ${c.pockets} vide${s}` : 'aucun vide : plus rien dans le brouillard à l\'intérieur'}</span><span class="nw">${c.pockets ? pct(c.fogged, c.enclosed) + '\u00a0%' : ''}</span></div>
      ${c.idf === 'out' || c.idf === 'part' ? `<div class="kv"><span>${idfLabel(c.idf)}</span><span></span></div>` : ''}
    </div>
    <div class="row wrap">${areaRes.comps.map((x, j) => `<button class="btn small ${j === i ? 'primary' : ''}" data-area="${j}">Aire ${j + 1} · ${fmtArea(x.enclosed)}${flag(x.idf)}</button>`).join('')}
    <button id="areaHide" class="btn small ghost">Masquer</button></div>
    <p class="muted small">Aire = tout ce qui est enfermé par tes traces ; vide = un morceau de brouillard à l'intérieur. Une coupure de moins de ~12 m ne rouvre pas la boucle.</p>`;
  $$('[data-area]').forEach(b => b.onclick = () => showArea(+b.dataset.area));
  $('#areaHide').onclick = hideArea;
}
$('#areaBtn').onclick = () => showArea();

// ---------------- commune search: all local, from the limits saved on the phone ----------------
let suggestN = 0;
$('#communeQ').addEventListener('input', async e => {
  const q = e.target.value.trim(), ul = $('#communeList'), n = ++suggestN;
  if (q.length < 2) { ul.hidden = true; return; }
  try {
    const list = await data.searchCommunes(q, 8);
    if (n !== suggestN) return;
    ul.innerHTML = list.map(f => { const p = conquest.stat(f.code); return `<li data-code="${f.code}">${lvDot(levelOf(f.code))}<span>${esc(f.nom)} <small>${esc(f.cp)}</small></span><span class="r">${p ? percentText(p.p) + ' %' : ''}</span></li>`; }).join('') || '<li class="muted">Aucun résultat dans cette région</li>';
    ul.hidden = false;
  } catch (err) { ul.hidden = true; toast("Limites indisponibles : ouvre une fois l'appli avec du réseau pour les garder sur ce téléphone.", true); }
});
$('#communeList').onclick = e => { const li = e.target.closest('li[data-code]'); if (li) { $('#communeList').hidden = true; $('#communeQ').blur(); openCommune(li.dataset.code); } };
$('#communeQ').addEventListener('keydown', e => { if (e.key === 'Enter') $('#communeList li[data-code]')?.click(); });
async function openCommune(code, fitView = true) {
  let f;
  try { f = await data.communeByCode(code); }
  catch (e) { toast("Limites indisponibles : ouvre une fois l'appli avec du réseau pour les garder sur ce téléphone.", true); return; }
  if (!f) { toast('Zone introuvable.', true); return; }
  ls.set(data.regionKey('lastCommune'), code); $('#communeQ').value = f.nom;
  const p = analyze({ name: f.nom, code, older: f.older, geom: f.geom, bbox: f.bbox }, fitView);
  addRecent(f);
  return p;
}
$('#communeHere').onclick = () => locate(async ([lon, lat]) => {
  const f = await data.communeAt(lon, lat).catch(() => null);
  if (f) openCommune(f.code); else toast("Position hors de la région sélectionnée.", true);
});
$('#viewHere').onclick = () => {
  if (map.getZoom() < 14) { toast('Zoome un peu plus (quartier) pour analyser la zone affichée.'); return; }
  const b = map.getBounds(), bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
  analyze({ name: 'la zone affichée', geom: null, bbox }, false); drawRecents();
};

const { locate, stopWatch } = initLocation({ map, $, css, toast, chip, fogStatus });

const state = {
  get current() { return current; }, get curTab() { return curTab; },
  get fog() { return fog; }, get fogMeta() { return fogMeta; },
  get radius() { return radius; }, get wiping() { return wiping; },
  get areaOn() { return areaOn; },
};
const ui = { $, $$, css, esc, pct, phone, toast, setHead, setLegend, rpc, map, sheet };
const conquest = initConquest({ ui, state, showTab, selectTab, tabLayers, openCommune });
const { conquestLayer, conqRenderer, showConquest, drawConquest, tapStats, levelOf,
  lvDot, levelFromPct, LEVELS, LEVEL_MIN, savePct, pctsReady } = conquest;
const routing = initRoutingUI({ ui, state, locate, routeLayer, markerLayer, tapStats, progTxt });
const { clearRoute, setMode, cancelChoice, padBbox } = routing;
const { addRecent, drawRecents } = initHistory({ $, esc, levelOf, lvDot, openCommune, state });
const journal = initJournal(ui,state,conquest,hk);
const sync = initSync({ $, state, chip, toast, fogStatus, setFog, startCommune, esc });
const { dbxUi, syncDropbox } = sync;
data.onDataUpdate(async m => {
  clearRoute();
  conquest.reset(false);
  try { await rpc('useManifest', m); } catch (e) { toast(e.message, true); return; }
  if (conquest.active) showConquest();
  if (current?.code) openCommune(current.code, false);
});

$('#fogSel').value = fogStyle;
$('#fogSel').onchange = e => { fogStyle = e.target.value; ls.set('fogStyle2', fogStyle); fogLayer.setOpacity(fogStyle === 'brume' ? 1 : 0.7); fogLayer.redraw(); };
$('#baseSel').value = BASES[ls.get('base')] ? ls.get('base') : 'epure';
$('#baseSel').onchange = e => { ls.set('base', e.target.value); setBase(); };

$('#tol').value = radius; $('#tolV').textContent = Math.round(radius * 6);
$('#tol').oninput = e => { $('#tolV').textContent = Math.round(e.target.value * 6); };
$('#tol').onchange = e => {
  if (radius === +e.target.value) return;
  radius = +e.target.value;
  ls.set('tol', radius);
  conquest.reset(true);
  map.closePopup();
  if (conquest.active) drawConquest();
  if (current) analyze(current, false);
};

$('#wipe').onclick = () => ($('#wipeConfirm').hidden = false);
$('#wipeNo').onclick = () => ($('#wipeConfirm').hidden = true);
$('#wipeYes').onclick = async () => {
  if (sync.importing || wiping) return;
  wiping = true;
  journal.stop();
  conquest.stop();
  stopWatch();
  try {
    if (dbx.isConnected()) await dbx.disconnect();
    await wipeAll();
    location.reload();
  } catch {
    wiping = false;
    dbxUi();
    toast("Effacement incomplet. Vérifie l’accès au stockage du navigateur puis réessaie.", true);
  }
};

// ---------------- startup ----------------
function startCommune() {
  const last = ls.get(data.regionKey('lastCommune'));
  if (last) { openCommune(last); return; }
  $('#communeOut').innerHTML = `<div class="empty"><b>${hk ? 'Choisis un district.' : 'Choisis une commune.'}</b> Tape son nom, touche <b>Ici</b> pour ta position, ou touche la carte.</div>`;
}
(async () => {
  dbxUi(); drawRecents();
  let redirected = false;
  try {
    if (await dbx.handleRedirect()) { dbxUi(); toast('Dropbox connecté.'); showTab('data'); redirected = true; }
  } catch (e) { toast(e.message, true); }
  const saved = await idbGet('fog');
  if (saved?.keys && !fog) {
    fog = FogMap.deserialize(saved); fogMeta = saved.meta;
    rpc('setFog', { keys: saved.keys, data: saved.data }).catch(e => toast(e.message, true));
    fogLayer.redraw();
  }
  fogStatus();
  await pctsReady;
  if (fog) journal.resume(true);
  if (hk && conquest.active) { conquest.reset(false); showConquest(); }
  if (redirected) await syncDropbox();
  else if (dbx.isConnected() && ls.get('dbx_auto') !== '0' && !new URLSearchParams(location.search).has('nosync')) syncDropbox();
  if (!fog) {
    showTab('data');
    $('#communeOut').innerHTML = `<div class="empty"><b>Commence par tes traces.</b> Dans Fog of World : Réglages → Snapshot → Take Snapshot, puis charge le fichier .fwss dans Données. Ou connecte Dropbox pour que ce soit automatique.</div>`;
  } else startCommune();
  data.loadCommunes().then(drawRecents, () => {}); // have the commune limits on the phone from the first launch
})();

if ('serviceWorker' in navigator) {
  const opened = Date.now();
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  // A new version took over. Just after opening, switch to it straight away; later, never
  // interrupt what you are doing: offer it instead.
  let done = false;
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (done || !had) return; done = true;
    if (Date.now() - opened < 4000 || document.hidden) location.reload();
    else toast('Nouvelle version installée.', false, { label: 'Recharger', fn: () => location.reload() });
  });
}
