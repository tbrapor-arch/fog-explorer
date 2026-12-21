import { toGPX, toKML } from './route.js';
import { distM, km, percentText } from './streets.js';
import { ls } from './store.js';
import * as data from './data.js';
export function initRoutingUI({ ui, state, locate, routeLayer, markerLayer, tapStats, progTxt }) {
  const { $, $$, css, esc, pct, phone, toast, setHead, setLegend, rpc, map, sheet } = ui;
  const { setSheet, sheetPeek, sheetOpen, fit } = sheet;
  // ---------------- addresses ----------------
  async function geocode(q, signal) {
    if (data.isHK) {
      try {
        const r = await fetch('https://www.als.gov.hk/lookup?q=' + encodeURIComponent(q) + '&n=6',
          { headers:{ Accept:'application/json' }, signal });
        if (!r.ok) return [];
        const json = await r.json();
        return (json.SuggestedAddress || []).flatMap(item => {
          const a = item.Address?.PremisesAddress;
          const geo = a?.GeospatialInformation?.[0];
          const en = a?.EngPremisesAddress, zh = a?.ChiPremisesAddress;
          const coordinates = [+geo?.Longitude, +geo?.Latitude];
          if (!coordinates.every(Number.isFinite)) return [];
          const label = [en?.BuildingName, en?.EngStreet?.BuildingNoFrom,
            en?.EngStreet?.StreetName, zh?.BuildingName, zh?.ChiStreet?.StreetName].filter(Boolean).join(' ');
          return [{properties:{label:label || q},geometry:{coordinates}}];
        });
      } catch { return []; }
    }
    const c = map.getCenter();
    for (const base of ['https://data.geopf.fr/geocodage/search', 'https://api-adresse.data.gouv.fr/search/']) {
      try {
        const r = await fetch(`${base}?q=${encodeURIComponent(q)}&limit=5&lat=${c.lat.toFixed(3)}&lon=${c.lng.toFixed(3)}`, { signal });
        if (r.ok) return (await r.json()).features || [];
      } catch (e) { if (signal.aborted) return []; }
    }
    return [];
  }
  const pts = { from: null, to: null };
  let panned = false;
  map.on('dragstart', () => { panned = true; });
  function setPoint(which, lonlat, label) {
    cancelChoice();
    clearRoute();
    if (data.isHK && (lonlat[0] < 113.75 || lonlat[0] > 114.5 || lonlat[1] < 22.1 || lonlat[1] > 22.6)) {
      toast('Point hors de Hong Kong. Change de région dans Données ou choisis un point sur la carte.', true);
      return;
    }
    panned = false;
    pts[which] = lonlat;
    $(which === 'from' ? '#fromQ' : '#toQ').value = label || `${lonlat[1].toFixed(5)}, ${lonlat[0].toFixed(5)}`;
    drawMarkers();
    if (phone()) setSheet('half');
    fit(L.latLngBounds([[lonlat[1], lonlat[0]]]), 15);
  }
  function drawMarkers() {
    markerLayer.clearLayers();
    for (const [k, txt] of [['from', 'A'], ['to', 'B']]) {
      if (!pts[k] || (k === 'to' && mode !== 'ab')) continue;
      L.marker([pts[k][1], pts[k][0]], { icon: L.divIcon({ className: '', html: `<div class="pin">${txt}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] }) }).addTo(markerLayer);
    }
  }
  // Only the latest choice may update a point, even when GPS or a search returns late.
  let choice = 0, picking = null, addressTimer, search;
  function cancelChoice() {
    choice++;
    clearTimeout(addressTimer);
    search?.abort();
    picking = null;
    $('#pickHint').hidden = true;
    $('#map').classList.remove('picking');
    $$('.suggest[data-for]').forEach(ul => { ul.hidden = true; });
    $$('[data-pick], [data-station]').forEach(b => {
      b.classList.remove('picking');
      b.setAttribute('aria-pressed', false);
    });
    $$('[data-gps]').forEach(b => { b.textContent = 'GPS'; b.removeAttribute('aria-busy'); });
  }
  function stopPicking() { cancelChoice(); sheetOpen(); }
  $('#pickHint button').onclick = stopPicking;
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && state.curTab === 'route') stopPicking();
  });
  document.addEventListener('click', e => {
    if (state.curTab === 'route' && !picking && !e.target.closest('.field, .suggest')) cancelChoice();
  });
  function showChoices(ul) {
    ul.hidden = false;
    if (phone()) setSheet('full');
    ul.closest('.field').scrollIntoView({ block: 'start' });
  }
  for (const which of ['from', 'to']) {
    const inp = $('#' + which + 'Q'), ul = $('.suggest[data-for="' + which + 'Q"]');
    inp.addEventListener('focus', cancelChoice);
    inp.addEventListener('input', () => {
      cancelChoice();
      pts[which] = null;
      clearRoute();
      drawMarkers();
      const q = inp.value.trim(), token = choice;
      if (q.length < (data.isHK ? 2 : 3)) return;
      addressTimer = setTimeout(async () => {
        search = new AbortController();
        const f = await geocode(q, search.signal);
        if (token !== choice) return;
        ul.innerHTML = f.map((x, i) => `<li data-i="${i}">${esc(x.properties.label)}</li>`).join('') || '<li class="muted">Aucune adresse trouvée</li>';
        showChoices(ul);
        ul.querySelectorAll('li[data-i]').forEach(li => li.onclick = () => {
          const x = f[+li.dataset.i];
          setPoint(which, x.geometry.coordinates, x.properties.label);
        });
      }, 300);
    });
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !ul.hidden) ul.querySelector('li[data-i]')?.click();
    });
  }
  $$('[data-gps]').forEach(b => b.onclick = () => {
    cancelChoice();
    const token = choice;
    b.textContent = 'GPS…';
    b.setAttribute('aria-busy', true);
    locate(ll => setPoint(b.dataset.gps, ll, 'Ma position'), () => token === choice, cancelChoice);
  });
  $$('[data-pick]').forEach(b => b.onclick = () => {
    if (picking === b.dataset.pick) return stopPicking();
    cancelChoice();
    picking = b.dataset.pick;
    b.classList.add('picking');
    b.setAttribute('aria-pressed', true);
    $('#pickHint span').textContent = picking === 'from' ? 'Touche la carte pour le départ' : 'Touche la carte pour l’arrivée';
    $('#pickHint').hidden = false;
    $('#map').classList.add('picking');
    map.closePopup();
    sheetPeek();
  });
  map.on('click', e => {
    if (!picking) { tapStats(e.latlng); return; }
    setPoint(picking, [e.latlng.lng, e.latlng.lat]);
  });

  // ---------------- routing ----------------
  let mode = 'ab';
  const MODES = { ab: '#modeAB', loop: '#modeLoop', com: '#modeCom' };
  function setMode(m) {
    cancelChoice();
    if (m !== mode) clearRoute();
    mode = m;
    for (const [k, sel] of Object.entries(MODES)) { $(sel).classList.toggle('on', k === m); $(sel).setAttribute('aria-checked', k === m); }
    $('#toField').hidden = m !== 'ab'; $('#loopField').hidden = m !== 'loop'; $('#comField').hidden = m !== 'com';
    if (m === 'com') $('#comName').textContent = state.current?.geom ? state.current.name : 'aucun choix';
    drawMarkers();
  }
  $('#modeAB').onclick = () => setMode('ab'); $('#modeLoop').onclick = () => setMode('loop'); $('#modeCom').onclick = () => setMode('com');
  $('#loopKm').oninput = e => ($('#loopKmV').textContent = e.target.value);
  $('#comKm').oninput = e => ($('#comKmV').textContent = e.target.value);
  $('#charm').checked = ls.get('charm') !== '0';
  $('#charm').onchange = e => ls.set('charm', e.target.checked ? '1' : '0');

  // Station choices are independent for departure and arrival.
  $$('[data-station]').forEach(b => b.onclick = async () => {
    const close = b.getAttribute('aria-pressed') === 'true';
    cancelChoice();
    if (close) return;
    const token = choice, which = b.dataset.station;
    const ul = $('.suggest[data-for="' + which + 'Q"]');
    b.setAttribute('aria-pressed', true);
    b.classList.add('picking');
    const useCommune = which === 'from' && state.current?.geom && !pts.from;
    const center = map.getCenter();
    // The panel offsets the map centre during fitBounds. Anchor nearby
    // arrival searches on the departure until the user pans farther away.
    const nearStart = which === 'to' && pts.from && !panned;
    const ref = pts[which] || (nearStart ? pts.from : [center.lng, center.lat]);
    const bbox = useCommune ? padBbox([[state.current.bbox[1], state.current.bbox[0]], [state.current.bbox[3], state.current.bbox[2]]], 800) : padBbox([ref], 2500);
    ul.innerHTML = '<li class="muted"><span class="spin"></span> Recherche des gares…</li>';
    showChoices(ul);
    try {
      const list = await data.loadStations(bbox);
      if (token !== choice) return;
      const c = useCommune ? [(bbox[1] + bbox[3]) / 2, (bbox[0] + bbox[2]) / 2] : ref;
      const near = list.map(x => ({ ...x, d: distM(...c, x.lon, x.lat) })).sort((a, b) => a.d - b.d).slice(0, 12);
      ul.innerHTML = near.map((x, i) => `<li data-i="${i}"><span>${esc(x.name)} <small>${esc(x.kind)}</small></span><span class="r">${km(x.d)}</span></li>`).join('') || '<li class="muted">Aucune gare trouvée ici</li>';
      ul.querySelectorAll('li[data-i]').forEach(li => li.onclick = () => {
        const x = near[+li.dataset.i];
        setPoint(which, [x.lon, x.lat], /^gare /i.test(x.name) ? x.name : 'Gare ' + x.name);
      });
    } catch (e) { if (token === choice) ul.innerHTML = `<li class="muted">${esc(e.message)}</li>`; }
  });

  function padBbox(points, padM) {
    let s = 90, w = 180, n = -90, e = -180;
    for (const [lon, lat] of points) { s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lon); e = Math.max(e, lon); }
    const dLat = padM / 111320, dLon = padM / (111320 * Math.cos(s * Math.PI / 180));
    return [s - dLat, w - dLon, n + dLat, e + dLon];
  }

  let routes = [], routeVersion = 0, pendingRoute;
  function clearRoute() {
    routeVersion++;
    pendingRoute?.abort();
    pendingRoute = null;
    $('#go').disabled = false;
    $('#busyBar').hidden = true;
    routes = [];
    routeLayer.clearLayers();
    $('#routeOut').replaceChildren();
    setHead('route', 'Itinéraire');
    setLegend('route', '');
  }
  for (const id of ['loopKm', 'comKm', 'comEnd', 'charm', 'tol']) {
    $('#' + id).addEventListener('input', clearRoute);
  }
  $('#go').onclick = async () => {
    if (picking || $('[data-gps][aria-busy]')) {
      toast('Termine la sélection du point avant de lancer le calcul.');
      return;
    }
    cancelChoice();
    clearRoute();
    const version = routeVersion, out = $('#routeOut');
    if (!state.fog) { out.innerHTML = `<div class="empty"><b>Il manque tes traces.</b> Charge-les dans l'onglet Données.</div>`; return; }
    if (mode === 'com' && !state.current?.geom) { toast("Choisis d'abord une zone dans le premier onglet.", true); return; }
    if (!pts.from) { toast('Choisis un départ (adresse, GPS, gare ou carte).', true); return; }
    if (mode === 'ab' && !pts.to) { toast('Choisis une arrivée.', true); return; }
    const target = +$('#loopKm').value * 1000, comBudget = +$('#comKm').value * 1000, toStation = $('#comEnd').value === 'station';
    let bbox;
    if (mode === 'loop') bbox = padBbox([pts.from], target / 2.6);
    else if (mode === 'com') {
      const [s, w, n, e] = state.current.bbox;
      bbox = padBbox([[w, s], [e, n], pts.from], 500);
      if (data.isHK) {
        // Bound the routing graph for large island districts by the walking budget.
        const near = padBbox([pts.from], comBudget / (toStation ? 1 : 2) + 600);
        bbox = bbox.map((x,i) => i<2 ? Math.max(x,near[i]) : Math.min(x,near[i]));
      }
      if (!data.isHK && distM(bbox[1], bbox[0], bbox[3], bbox[2]) > 22000) { toast('Départ trop loin de la commune : choisis un départ dedans ou à côté.', true); return; }
    } else {
      const d = distM(...pts.from, ...pts.to);
      if (d > 15000) { toast('A et B sont à plus de 15 km : découpe le trajet en étapes.', true); return; }
      bbox = padBbox([pts.from, pts.to], Math.max(500, d * 0.18));
    }
    const curMode = mode;
    pendingRoute = new AbortController();
    $('#go').disabled = true; out.innerHTML = `<p class="muted"><span class="spin"></span> <span id="routeSay">Chargement des rues…</span></p>`;
    $('#busyBar').hidden = false;
    try {
      const say = m => { const p = $('#routeSay'); if (p) p.textContent = m; };
      const result = await rpc('route', { mode: curMode, from: pts.from, to: pts.to, target, comBudget, toStation, geom: state.current?.geom || null, comName: state.current?.name || '', bbox, charm: $('#charm').checked, radius: state.radius },
        (d, t) => say(typeof d === 'string' ? d : progTxt('Téléchargement des rues', d, t)), [], pendingRoute.signal);
      if (version !== routeVersion) return;
      routes = result;
      // route tab shows only routes; the commune view keeps its own layers
      const base = routes[0].len;
      out.innerHTML = routes.map((r, i) => `
        <div class="card" data-i="${i}">
          <div class="t"><span>${esc(r.label)}</span><span>+${km(r.fresh)} nouveaux</span></div>
          <div class="split" title="Part de rues nouvelles"><i style="width:${100*r.fresh/r.len}%"></i></div>
          <div class="kv"><span>${km(r.len)} · ~${Math.round(r.len / 1000 / 4.5 * 60)} min</span><span>${percentText(r.fresh/r.len)} % de rues nouvelles${curMode === 'ab' && i ? ' · détour +' + pct(r.len - base, base) + ' %' : ''}</span></div>
          ${curMode === 'loop' ? `<div class="kv"><span>${Math.abs(r.len - target) < 1 ? 'Distance cible atteinte' : Math.round(Math.abs(r.len - target)) + ' m de ' + (r.len > target ? 'plus' : 'moins')} · ${r.repeated < 1 ? 'aucun tronçon répété' : Math.round(r.repeated) + ' m en double'}</span></div>` : ''}
          ${r.note ? `<div class="kv"><span>${esc(r.note)}</span></div>` : ''}
          <div class="acts"><button class="btn small primary" data-kml="${i}">Tracé KML</button><button class="btn small" data-gpx="${i}">GPX</button><a class="btn small ghost" data-gm="${i}" target="_blank" rel="noopener noreferrer">Itinéraire Google</a></div>
        </div>`).join('') + `<details class="howto"><summary>Ouvrir le tracé dans une appli de carte</summary><p class="muted small" style="margin-top:8px">KML / GPX : le tracé exact. Sur Android, Google Maps ne sait pas ouvrir ces fichiers : installe Organic Maps (gratuit, sans compte) ou OsmAnd, puis choisis-le « Toujours » à l'ouverture. Sur ordinateur : Google My Maps ou Google Earth. « Itinéraire Google » lance la navigation, mais Google recalcule entre 8 points de passage : le tracé peut différer.</p></details>`;
      $$('#routeOut .card').forEach(c => c.onclick = e => { if (!e.target.closest('.acts')) selectRoute(+c.dataset.i); });
      $$('[data-gpx]').forEach(b => b.onclick = () => saveGPX(routes[+b.dataset.gpx]));
      $$('[data-kml]').forEach(b => b.onclick = () => saveKML(routes[+b.dataset.kml]));
      $$('[data-gm]').forEach(a => (a.href = gmapsUrl(routes[+a.dataset.gm])));
      if (state.curTab === 'route' && phone() && sheet.at === 'full') setSheet('half');
      selectRoute(curMode === 'ab' && routes.length > 1 ? 1 : 0);
      if (state.curTab === 'route') out.scrollIntoView({ block: 'start' });
    } catch (e) { if (version === routeVersion) out.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
    finally {
      if (version === routeVersion) {
        pendingRoute = null;
        $('#go').disabled = false;
        $('#busyBar').hidden = true;
      }
    }
  };
  // All variants on the map. The selected one is coloured piece by piece:
  // orange = streets you've never walked, blue = already done. Others: thin, tap their label to pick.
  function selectRoute(i) {
    routeLayer.clearLayers();
    const ll = c => [c[1], c[0]];
    routes.forEach((r, j) => {
      if (j === i) return;
      L.polyline(r.coords.map(ll), { color: '#fff', weight: 6, opacity: .8, interactive: false }).addTo(routeLayer);
      L.polyline(r.coords.map(ll), { color: css('--muted'), weight: 3.5, opacity: .9, dashArray: '2 7', lineCap: 'round', interactive: false }).addTo(routeLayer);
    });
    const r = routes[i], cNew = css('--new'), cDone = css('--done');
    L.polyline(r.coords.map(ll), { color: '#fff', weight: 10, opacity: .95, interactive: false }).addTo(routeLayer);
    const runs = { true: [], false: [] };
    let run = [ll(r.coords[0])], freshRun = !!r.isNew[0];
    for (let k = 0; k < r.isNew.length; k++) {
      if (!!r.isNew[k] !== freshRun) { runs[freshRun].push(run); run = [run[run.length - 1]]; freshRun = !!r.isNew[k]; }
      run.push(ll(r.coords[k + 1]));
    }
    runs[freshRun].push(run);
    for (const s of [false, true]) if (runs[s].length) L.polyline(runs[s], { color: s ? cNew : cDone, weight: 6, opacity: 1, lineCap: 'butt', interactive: false }).addTo(routeLayer);
    // labels to switch variant from the map
    routes.forEach((x, j) => {
      const at = x.coords[Math.floor(x.coords.length * (0.35 + 0.15 * j))] || x.coords[0];
      L.marker(ll(at), { icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="rlab${j === i ? ' on' : ''}">${esc(x.label)} · ${km(x.len)}</span>` }) })
        .on('click', () => selectRoute(j)).addTo(routeLayer);
    });
    setLegend('route', `<span><i class="sw new" style="border-top-width:5px"></i>nouveau</span><span><i class="sw done" style="border-top-width:5px"></i>déjà fait</span>${routes.length > 1 ? `<span><i class="sw" style="border-color:${css('--muted')};border-top-style:dotted"></i>autres variantes</span>` : ''}`);
    setHead('route', r.label, `${km(r.len)} · +${km(r.fresh)} nouveaux`);
    if (state.curTab === 'route') fit(L.latLngBounds(routes.flatMap(x => x.coords.map(ll))));
    $$('#routeOut .card').forEach(c => c.classList.toggle('sel', +c.dataset.i === i));
  }
  // share sheet first (Android offers the installed map apps directly), plain download otherwise
  async function handOff(text, type, filename) {
    const blob = new Blob([text], { type });
    try {
      const file = new File([blob], filename, { type });
      if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: filename }); return; }
    } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const fileName = (r, ext) => `fog-explorer-${r.label.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\W+/g, '-')}-${(r.len / 1000).toFixed(1).replace('.', ',')}km.${ext}`;
  function saveKML(r) { handOff(toKML(r.coords, `Fog Explorer · ${r.label} · ${km(r.len)}`), 'application/vnd.google-earth.kml+xml', fileName(r, 'kml')); }
  function saveGPX(r) { handOff(toGPX(r.coords, 'Fog Explorer – ' + r.label), 'application/gpx+xml', fileName(r, 'gpx')); }
  function gmapsUrl(r) {
    const c = r.coords, f = p => `${p[1].toFixed(6)},${p[0].toFixed(6)}`, n = 8, wps = [];
    for (let k = 1; k <= n; k++) wps.push(f(c[Math.floor(k * (c.length - 1) / (n + 1))]));
    return `https://www.google.com/maps/dir/?api=1&travelmode=walking&origin=${f(c[0])}&destination=${f(c[c.length - 1])}&waypoints=${encodeURIComponent(wps.join('|'))}`;
  }
  return { clearRoute, setMode, cancelChoice, padBbox, get mode() { return mode; } };
}
