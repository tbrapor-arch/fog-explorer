import { idbGet, idbSet, ls } from './store.js';
import * as data from './data.js';
import { km } from './streets.js';

function roadSummary(features, stats, stale) {
  let total = 0, done = 0, missing = 0;
  for (const { code } of features) {
    const e = stats[code];
    if (!e || stale(code)) { missing++; continue; }
    total += e.km;
    done += e.km * e.p;
  }
  const percent = total ? done * 100 / total : 0;
  const label = missing ? 'partiel' : !total ? '—' :
    percent > 0 && percent < 0.1 ? '&lt; 0,1 %' :
    percent > 99.9 && percent < 100 ? '&gt; 99,9 %' :
    percent.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %';
  return { total, missing, percent, label, distance: missing === features.length ? '—' : km(done) };
}

export function initConquest({ ui, state, showTab, selectTab, tabLayers, openCommune }) {
  const { $, $$, css, esc, toast, setHead, setLegend, rpc, map, sheet } = ui;
  const hk = data.isHK, noun = hk ? 'district' : 'commune';
  const regionName = hk ? 'Hong Kong' : 'Île-de-France';
  const areaText = n => n.toLocaleString('fr-FR',{maximumFractionDigits:5});
  const share = (v,t) => t ? areaText(100*v/t) + ' %' : '—';
  const { fit, sheetPeek } = sheet;
  // ---------------- levels ----------------
  // By % of street length walked. "Finie" stops at 90 %: a few streets are always unreachable or badly mapped.
  const LEVELS = ['Vierge', 'Traversée', 'Visitée', 'Explorée', 'Conquise', 'Finie'];
  const LEVEL_MIN = [0, 0, 0.10, 0.25, 0.50, 0.90];
  function levelFromPct(p, touchedOrPos) {
    for (let i = LEVELS.length - 1; i >= 2; i--) if (p >= LEVEL_MIN[i]) return i;
    return touchedOrPos || p > 0 ? 1 : 0;
  }
  let pcts = {};
  const pctsReady = idbGet(data.regionKey('pcts')).then(v => { if (v?.radius === state.radius && v.values) pcts = v.values; });
  function persistStats() {
    if (!state.wiping) return idbSet(data.regionKey('pcts'), { radius: state.radius, values: pcts });
  }
  let touched = null, touchedP = null;
  function ensureTouched() {
    if (touchedP) return touchedP;
    const request = rpc('touched').then(counts => {
      if (touchedP === request) touched = counts;
      return counts;
    }, error => {
      if (touchedP === request) touchedP = null; // allow retry after a transient error
      throw error;
    });
    return touchedP = request;
  }
  // a commune's % is recomputed only when you have new traces in it (its explored-pixel count changed)
  const pxIn = code => touched ? (touched[code] || 0) : undefined;
  const beenIn = code => (touched?.[code] || 0) >= (hk ? Number.EPSILON : 4);
  const isStale = code => { const e = pcts[code]; if (!e) return beenIn(code); if (e.version !== data.mapVersion() || e.px === undefined) return true; return touched ? e.px !== pxIn(code) : false; };
  const levelOf = code => { const p = pcts[code]?.p; return p !== undefined ? levelFromPct(p, beenIn(code) || !touched) : beenIn(code) ? 1 : 0; };
  async function savePct(code, e, target = pcts) {
    try { await ensureTouched(); } catch (err) {}
    if (target !== pcts) return;
    pcts[code] = { ...e, t: Date.now(), px: pxIn(code) }; persistStats();
    if (conquestOn) drawConquest();
  }
  const lvDot = lv => `<i class="lvdot" style="background:var(--lv${lv})"></i>`;

  // ---------------- conquest: every commune of Île-de-France by level ----------------
  let idfFeats = null, conquestOn = false;
  map.createPane('conq').style.zIndex = 250;
  const conqRenderer = L.canvas({ pane: 'conq' });
  const conquestLayer = L.layerGroup();
  const DEPTS = { '75': 'Paris', '77': 'Seine-et-Marne', '78': 'Yvelines', '91': 'Essonne', '92': 'Hauts-de-Seine', '93': 'Seine-Saint-Denis', '94': 'Val-de-Marne', '95': "Val-d'Oise" };
  const deptOf = code => code.slice(0, 2);
  let conqDept = hk ? 'all' : ls.get('conqDept') || 'all', conqView = ls.get('conqView') || 'visit', deptGeo = null;
  const visited = code => levelOf(code) > 0;

  // Group by department and colour. Rebuild only groups whose membership
  // changed, keeping Leaflet's projected coordinates for the other groups.
  const layers = new Map();
  let renderedFeatures, borderLayer, borderKey;
  function drawConquest(refit = false) {
    if (!idfFeats) return;
    if (renderedFeatures !== idfFeats) {
      conquestLayer.clearLayers();
      layers.clear();
      borderLayer = borderKey = null;
      renderedFeatures = idfFeats;
    }
    const cols = LEVELS.map((_, i) => css('--lv' + i)), n = LEVELS.map(() => 0);
    const feats = idfFeats.filter(f => conqDept === 'all' || deptOf(f.code) === conqDept);
    const cVis = css('--done'), cNo = css('--lv0'), cBg = css('--paper'), cFg = css('--fg');
    // one shape per department and colour
    const groups = new Map();
    for (const f of feats) {
      const lv = levelOf(f.code); n[lv]++;
      const fill = conqView === 'visit' ? (lv ? cVis : cNo) : cols[lv], k = deptOf(f.code) + fill + (lv ? '|1' : '|0');
      let g = groups.get(k); if (!g) groups.set(k, g = { fill, on: lv > 0, polys: [], codes: [] });
      g.codes.push(f.code);
      if (f.geom.type === 'Polygon') g.polys.push(f.geom.coordinates); else for (const p of f.geom.coordinates) g.polys.push(p);
    }
    for (const [key, old] of layers) {
      if (groups.get(key)?.codes.join(',') === old.signature) continue;
      conquestLayer.removeLayer(old.layer);
      layers.delete(key);
    }
    for (const [key, g] of groups) {
      if (layers.has(key)) continue;
      const layer = L.geoJSON({ type: 'MultiPolygon', coordinates: g.polys }, {
        pane: 'conq', renderer: conqRenderer, interactive: false,
        style: { color: cBg, weight: .7, fillColor: g.fill, fillOpacity: g.on ? .55 : .18 }
      }).addTo(conquestLayer);
      layers.set(key, { layer, signature: g.codes.join(',') });
    }
    // department borders + labels
    const per = {};
    for (const f of idfFeats) { const d = deptOf(f.code); (per[d] ||= { n: 0, v: 0 }).n++; if (visited(f.code)) per[d].v++; }
    const signature = conqDept + JSON.stringify(per);
    if (deptGeo && (borderKey !== signature || refit)) {
      if (borderLayer) conquestLayer.removeLayer(borderLayer);
      borderLayer = L.featureGroup().addTo(conquestLayer);
      borderKey = signature;
      const shown = deptGeo.features.filter(d => conqDept === 'all' || d.properties.code === conqDept);
      const gj = L.geoJSON({ type: 'FeatureCollection', features: shown }, { pane: 'conq', renderer: conqRenderer, interactive: false, style: { color: cFg, weight: 2.2, opacity: .8, fill: false } }).addTo(borderLayer);
      if (conqDept === 'all') gj.eachLayer(l => {
        const c = l.feature.properties.code, st = per[c] || { n: 0, v: 0 };
        L.marker(l.getBounds().getCenter(), { pane: 'conq', interactive: false, icon: L.divIcon({ className: '', html: `<span class="dlab${'75 92 93 94'.includes(c) ? ' pc' : ''}"><b>${c}</b> ${st.v}/${st.n}</span>`, iconSize: [0, 0] }) }).addTo(borderLayer);
      });
      if (refit) fit(gj.getBounds());
    }
    borderLayer?.bringToFront();
    const tot = feats.length, vis = feats.filter(f => visited(f.code)).length;
    const pending = feats.filter(f => beenIn(f.code) && isStale(f.code)).length;
    const roads = roadSummary(feats, pcts, isStale);
    const region = conqDept === 'all';
    if (region && !hk) {
      for (const code of Object.keys(per)) {
        per[code].roads = roadSummary(feats.filter(f => deptOf(f.code) === code), pcts, isStale);
      }
    }
    const explored = hk ? feats.reduce((sum,f)=>sum+(pxIn(f.code)||0),0) : 0;
    const surface = hk ? feats.reduce((sum,f)=>sum+f.area,0) : 0;
    const place = hk ? 'à Hong Kong' : conqDept === 'all' ? 'en Île-de-France' : (conqDept === '75' ? 'à Paris' : 'en ' + DEPTS[conqDept]);
    const plur = vis > 1 ? 's' : '';
    setHead('idf', conqDept === 'all' ? regionName : DEPTS[conqDept], `${vis} ${noun}${plur} sur ${tot}`);
    $('#conquest').innerHTML = `
      ${region ? '' : '<button id="backIdf" class="btn small">← Île-de-France</button>'}
      <div class="stat">
        <div class="big">${vis}<small>${noun}${plur} ${hk ? 'visité' : 'visitée'}${plur} sur ${tot} ${place}</small></div>
        <div class="bar"><i style="width:${tot ? 100 * vis / tot : 0}%"></i></div>
      </div>
      <div class="row">
        <span class="muted small">Rues parcourues · ${roads.distance} ${roads.missing ? '· partiel (' + (tot - roads.missing) + '/' + tot + ' ' + noun + 's)' : 'sur ' + km(roads.total) + ' · ' + roads.label}</span>
      </div>
      ${hk ? `<p class="muted small">${areaText(explored)} km² explorés · ${share(explored,surface)} du territoire. Limites estimées d’après <a href="https://github.com/southparkstan123/hong-kong-geojson" target="_blank" rel="noopener">Hong Kong GeoJSON</a>.</p>` : ''}
      <div class="row" ${hk ? 'hidden' : ''}>
        <select id="conqDept" class="grow" aria-label="Zone">
          <option value="all">Toute l'Île-de-France</option>
          ${Object.entries(DEPTS).map(([c, nm]) => `<option value="${c}" ${c === conqDept ? 'selected' : ''}>${c} · ${nm}</option>`).join('')}
        </select>
      </div>
      <div class="seg" role="radiogroup" aria-label="Affichage">
        <button id="cvVisit" class="${conqView === 'visit' ? 'on' : ''}" role="radio" aria-checked="${conqView === 'visit'}">Visitée ou non</button>
        <button id="cvLevels" class="${conqView === 'levels' ? 'on' : ''}" role="radio" aria-checked="${conqView === 'levels'}">Niveaux</button>
      </div>
      ${conqView === 'levels' ? `<div class="levels">${LEVELS.map((l, i) => `<div><b>${n[i]}</b><span><i style="background:${cols[i]}"></i>${l}s</span></div>`).join('')}</div>
      <p class="muted small">En % des km de rues faites : traversée &lt; 10 %, visitée 10–25 %, explorée 25–50 %, conquise 50–90 %, finie ≥ 90 %.</p>` : ''}
      ${!hk && conqDept === 'all' ? `<ul class="list" id="deptList">${Object.entries(DEPTS).map(([c, nm]) => { const st = per[c] || { n: 0, v: 0 }; return `
        <li data-d="${c}"><span class="n">${c} · ${esc(nm)}</span><span class="v">${st.roads?.label || '—'}</span>
        <span class="s">${st.v}/${st.n} communes · ${st.roads?.distance || '—'} de rues
        ${st.roads && !st.roads.missing ? `<span class="bar"><i style="width:${st.roads.percent}%"></i></span>` : ''}</span></li>`; }).join('')}</ul>` : ''}
      <div class="row wrap">
        ${pending && pending < roads.missing && !batch ? `<button id="visitedCalc" class="btn small">Actualiser les zones visitées (${pending})</button>` : ''}
        ${roads.missing || batch ? `<button id="conquestCalc" class="btn small primary">Mettre à jour ${roads.missing} ${noun}${roads.missing > 1 ? 's' : ''} · rues</button>` : ''}
      </div>
      ${roads.missing ? '<p class="muted small">Le calcul inclut les zones vierges et peut télécharger des cartes. Reprise possible après arrêt.</p>' : ''}
      <p id="conquestProg" class="muted small" hidden></p>`;
    if (!state.areaOn) setLegend('idf', conqView === 'visit'
      ? `<span><i class="sq" style="background:${cVis}"></i>visitée</span><span><i class="sq" style="background:${cNo}"></i>pas encore</span>`
      : LEVELS.slice(1).map((l, i) => `<span><i class="sq" style="background:${cols[i + 1]}"></i>${l.toLowerCase()}</span>`).join(''));
    $('#conqDept').onchange = e => { stop(); conqDept = e.target.value; ls.set('conqDept', conqDept); drawConquest(true); };
    if (!region) $('#backIdf').onclick = () => {
      stop();
      conqDept = 'all';
      ls.set('conqDept', conqDept);
      drawConquest(true);
    };
    $('#cvVisit').onclick = () => { conqView = 'visit'; ls.set('conqView', conqView); drawConquest(); };
    $('#cvLevels').onclick = () => { conqView = 'levels'; ls.set('conqView', conqView); drawConquest(); };
    $$('#deptList li').forEach(li => li.onclick = () => { stop(); conqDept = li.dataset.d; ls.set('conqDept', conqDept); drawConquest(true); });
    if ($('#visitedCalc')) $('#visitedCalc').onclick = () => calcAll(true);
    if (hk && !state.fog) {
      $('#conquest .row.wrap').innerHTML = '<button class="btn small" id="hkImport">Charger mes traces</button>';
      $('#hkImport').onclick = () => showTab('data');
    }
    const btn = $('#conquestCalc');
    if (btn) {
      btn.onclick = () => batch ? stop() : calcAll();
      if (batch) btn.textContent = 'Arrêter';
    }
    drawComTable(feats);
  }

  // table: every commune with its %, level and when the % was last computed
  let tableAll = hk, tableQ = '';
  const fmtDay = t => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });
  function drawComTable(feats) {
    const rows = feats.filter(f => (tableAll || levelOf(f.code) > 0 || (pcts[f.code] && !pcts[f.code].background)) && (!tableQ || f.key.includes(tableQ)))
      .map(f => ({ f, p: pcts[f.code], lv: levelOf(f.code) }))
      .sort((a, b) => (b.p?.p ?? -1) - (a.p?.p ?? -1) || (hk ? (pxIn(b.f.code)||0)-(pxIn(a.f.code)||0) : 0) || a.f.nom.localeCompare(b.f.nom));
    const stale = r => r.p && isStale(r.f.code);
    const list = () => `${rows.slice(0, 400).map(r => `
        <li data-code="${r.f.code}"><span class="n">${lvDot(r.lv)}${esc(r.f.nom)}</span><span class="v">${r.p ? (hk ? (100*r.p.p).toLocaleString('fr-FR',{maximumFractionDigits:2}) : Math.round(r.p.p * 100)) + ' %' : '—'}</span>
        <span class="s">${hk && r.p ? km(r.p.p*r.p.km) + " sur " + km(r.p.km) + " de rues<br>" : ""}${hk ? `${areaText(pxIn(r.f.code)||0)} km² · ${share(pxIn(r.f.code)||0,r.f.area)} du district<br>` : ''}${LEVELS[r.lv]} · ${r.p ? 'calculé le ' + fmtDay(r.p.t) + (stale(r) ? ' · <b>à recalculer</b>' : '') : 'pas encore calculé'}</span></li>`).join('')}`;
    if (!$('#tableQ')) {
      $('#comTable').innerHTML = `
        <div class="row"><input id="tableQ" type="search" placeholder="Filtrer les ${noun}s" autocomplete="off">
        <label class="check small"><input type="checkbox" id="tableAll" ${tableAll ? 'checked' : ''}> vierges aussi</label></div>
        <ul class="list" id="tableList"></ul><p class="muted small" id="tableMore" hidden></p>`;
      $('#tableQ').oninput = e => { tableQ = data.norm(e.target.value); drawComTable(tableFeats); };
      $('#tableAll').onchange = e => { tableAll = e.target.checked; drawComTable(tableFeats); };
      $('#tableList').onclick = e => { const li = e.target.closest('li[data-code]'); if (li) { showTab('commune'); openCommune(li.dataset.code); } };
    }
    tableFeats = feats;
    $('#tableList').innerHTML = list();
    $('#tableMore').hidden = rows.length <= 400; $('#tableMore').textContent = `${rows.length - 400} autres : affine avec le filtre.`;
  }
  let tableFeats = [];
  function hideConquest() {
    conquestOn = false; tabLayers();
    if (!state.areaOn) setLegend('idf', ''); setHead('idf', regionName);
    $('#conquest').innerHTML = '<button id="conquestBtn" class="btn">Afficher la carte de mes communes</button>'; $('#conquestBtn').onclick = () => showConquest();
  }
  async function showConquest() {
    if (!state.fog && !hk) { toast("Charge d'abord tes traces (onglet Données).", true); showTab('data'); return; }
    if (!idfFeats) $('#conquest').innerHTML = '<div class="skel" style="height:64px"></div>';
    try {
      idfFeats = await data.loadCommunes();
      if (!hk) deptGeo ||= await fetch('geo/departements-idf.geojson').then(r => r.json()).catch(() => null);
      await Promise.all([ensureTouched(), pctsReady]);
      const first = !conquestOn;
      conquestOn = true; tabLayers();
      drawConquest(first);
      if (first && !deptGeo) fit(L.latLngBounds(hk ? [[22.14,113.81],[22.57,114.45]] : [[48.12, 1.45], [49.24, 3.56]]));
    } catch (e) { hideConquest(); toast('Limites des zones indisponibles : ouvre une fois l\'appli avec du réseau pour les garder sur ce téléphone.', true); }
  }
  $('#conquestBtn').onclick = () => showConquest();
  map.on('zoomend', () => map.getContainer().classList.toggle('zlo', map.getZoom() < 11));
  map.getContainer().classList.toggle('zlo', map.getZoom() < 11);
  $('#idfBtn').onclick = () => {
    if (state.curTab === 'idf' && conquestOn) { selectTab('commune'); return; }
    sheetPeek(); selectTab('idf');
  };
  let batch = null;
  function stop() {
    const running = batch;
    batch = null;
    running?.abort();
    if (running && conquestOn && !state.wiping) drawConquest();
  }
  function reset(clear) {
    stop();
    pcts = clear ? {} : { ...pcts };
    if (clear) persistStats();
    else touched = touchedP = null;
  }
  async function calcAll(visitedOnly = false) {
    const target = pcts;
    const list = tableFeats.filter(f => (!visitedOnly || beenIn(f.code)) && (!target[f.code] || isStale(f.code)))
      .sort((a, b) => Number(beenIn(b.code)) - Number(beenIn(a.code)));
    const task = batch = new AbortController();
    drawConquest();
    let failed = 0;
    try {
      const online = !(await data.getManifest());
      if (!hk && online && !visitedOnly && list.some(f => !beenIn(f.code))) {
        toast('Cartes régionales indisponibles. Réessaie avec du réseau.', true);
        return;
      }
      for (let i = 0; i < list.length && batch === task; i++) {
        const f = list[i], prog = $('#conquestProg');
        prog.hidden = false;
        prog.textContent = `${i + 1}/${list.length} : ${f.nom}…`;
        try {
          const stats = await rpc('stats', { code: f.code, radius: state.radius }, null, [], task.signal);
          if (batch !== task) break;
          target[f.code] = { ...stats, background: !beenIn(f.code), t: Date.now(), px: pxIn(f.code) };
          if (hk || i % 10 === 9) persistStats();
          if (online) await new Promise(resolve => setTimeout(resolve, 1500));
        } catch (e) {
          if (task.signal.aborted) break;
          failed++;
          if (online) await new Promise(resolve => setTimeout(resolve, 5000));
        }
      }
    } finally {
      if (target === pcts) persistStats();
      if (task === batch) {
        batch = null;
        drawConquest();
        if (failed) toast(`Zones non recalculées : ${failed}. Réessaie avec du réseau.`, true);
      }
    }
  }

  // tap anywhere on the map: quick stats of the commune there
  async function quickStats(f) {
    const target = pcts;
    if (!pcts[f.code] || isStale(f.code)) {
      target[f.code] = { ...(await rpc('stats', { code: f.code, radius: state.radius })), t: Date.now(), px: pxIn(f.code) };
      if (target !== pcts) throw new Error("Données modifiées, réessaie.");
      persistStats();
    }
    return target[f.code];
  }
  async function tapStats(latlng) {
    if (!state.fog && !hk) return;
    let f;
    try { f = await data.communeAt(latlng.lng, latlng.lat); await ensureTouched(); } catch (e) { return; }
    if (!f) return;
    if (hk) { showTab('commune'); openCommune(f.code); return; }
    const pop = L.popup({ maxWidth: 260, className: 'qpop' }).setLatLng(latlng).setContent(`<b>${esc(f.nom)}</b><br><span class="spin"></span> calcul…`).openOn(map);
    try {
      const e = await quickStats(f), lv = levelFromPct(e.p, beenIn(f.code));
      pop.setContent(`<b>${esc(f.nom)}</b><div class="qbig">${Math.round(e.p * 100)} %<small> des rues · ${LEVELS[lv]}</small></div>
        ${e.n ? `<div class="qs">${e.fin} rues finies sur ${e.n} · ${km(e.km)} de rues</div>` : ''}
        <div class="qs">calculé le ${fmtDay(e.t)}</div>
        <div class="qa"><button class="btn small" data-q="detail">Détail</button></div>`);
      const el = pop.getElement();
      el.querySelector('[data-q="detail"]').onclick = () => { map.closePopup(); showTab('commune'); openCommune(f.code); };
      if (conquestOn) drawConquest();
    } catch (err) { pop.setContent(`<b>${esc(f.nom)}</b><br>${esc(err.message)}`); }
  }
  async function applyJournal(rows,version,id) {
    const target=pcts;
    await ensureTouched();
    if (target!==pcts || state.wiping || state.fogMeta?.journalId!==id || data.mapVersion()!==version) return;
    for (const r of Object.values(rows)) {
      pcts[r.code]={version,km:r.total,p:r.total?r.done/r.total:0,fin:r.fin,n:r.n,
        t:Date.now(),px:pxIn(r.code),background:!beenIn(r.code)};
    }
    await persistStats();
    if (conquestOn && !state.wiping) drawConquest();
  }
  return { applyJournal, conquestLayer, conqRenderer, showConquest, drawConquest, tapStats, levelOf,
    lvDot, levelFromPct, LEVELS, LEVEL_MIN, savePct, pctsReady, stop, reset,
    stat: code => pcts[code], get active() { return conquestOn; }, get features() { return idfFeats; } };
}
