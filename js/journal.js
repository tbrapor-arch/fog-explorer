import { FogMap, WORLD } from './fog.js';
import { METHOD, percentText, buildNetwork, summarize, inGeometry } from './streets.js';
import { idbGet, putRequired, saveReport } from './store.js';

const names = {75:'Paris',77:'Seine-et-Marne',78:'Yvelines',91:'Essonne',92:'Hauts-de-Seine',93:'Seine-Saint-Denis',94:'Val-de-Marne',95:"Val-d’Oise"};
export function group(code, hk) {
  if (!hk) return code.slice(0,2) + ' · ' + names[code.slice(0,2)];
  if (['cw','es','wc','so'].includes(code)) return 'Hong Kong Island · 香港島';
  if (['ssp','ytm','kc','wts','kt'].includes(code)) return 'Kowloon · 九龍';
  return 'New Territories · 新界';
}

// Keep just the blocks needed to undo the last import while the report is pending.
export function changes(old, current) {
  const diff = [];
  if (!old) return diff;
  for (const [k,b] of old.blocks) {
    const next = current.blocks.get(k);
    if (!next || b.some((v,i)=>v!==next[i])) diff.push([k,b.slice()]);
  }
  for (const k of current.blocks.keys()) if (!old.blocks.has(k)) diff.push([k,null]);
  return diff;
}

export function previous(current,diff) {
  const old = new FogMap();
  old.blocks = new Map(current.blocks);
  for (const [k,b] of diff) {
    if (b) old.blocks.set(k,b);
    else old.blocks.delete(k);
  }
  return old;
}

function changedBounds([k]) {
  const x = Math.floor(k/65536)*64, y = (k%65536)*64;
  const lat = v => Math.atan(Math.sinh(Math.PI*(1-2*v/WORLD)))*180/Math.PI;
  // Include adjacent streets reached by GPS tolerance across a boundary.
  return [lat(y+64)-.002,x/WORLD*360-180.003,lat(y)+.002,(x+64)/WORLD*360-179.997];
}
export function measure(f,ways,now,old,radius) {
  const net = buildNetwork(ways,now,{radius,stats:true});
  const mask = Uint8Array.from(net.segs,s=>{
    const a=net.nodes.get(s.a), b=net.nodes.get(s.b);
    return inGeometry((a[0]+b[0])/2,(a[1]+b[1])/2,f.geom);
  });
  const inside = (_,i)=>mask[i];
  const st = summarize(net,inside);
  const {done,total} = st.roads;
  const before = old ? summarize(buildNetwork(ways,old,{radius,stats:true}),inside).roads.done : done;
  return {code:f.code,name:f.nom,done,total,gain:done-before,fin:st.finished,n:st.streets};
}

export function summary(items) {
  return items.reduce((a,r)=>({total:a.total+r.total,done:a.done+r.done,gain:a.gain+r.gain}),{total:0,done:0,gain:0});
}

export async function compareImport(job,now,data,progress,signal) {
  const old=previous(now,job.diff), boxes=job.diff.map(changedBounds);
  const list=await data.loadCommunes();
  const version=data.mapVersion();
  if (!job.hk && version==='overpass') throw Error('Cartes régionales indisponibles');
  const groups=new Map(), first=[], touched=new Set();
  for (const f of list) {
    const key=group(f.code,job.hk);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(f);
    const [a,b,c,d]=f.bbox;
    if (boxes.some(([s,w,n,e])=>s<=c && n>=a && w<=d && e>=b)) first.push(f);
  }
  const last=await idbGet(data.regionKey('journalIndex'));
  const reuse=last?.method===METHOD && last.id===job.prev && last.version===version && last.radius===job.radius && !job.hk;
  const computed={}, failed=[], results=[];
  let tick=0;
  async function run(f,changed) {
    signal.throwIfAborted();
    try {
      if (!changed && reuse && last.rows[f.code]) {
        computed[f.code]={...last.rows[f.code],gain:0};
        return;
      }
      const ways=await data.getWays(f.bbox,undefined,f.code);
      signal.throwIfAborted();
      if (f.older || ways.mapVersion==='older' || version!==data.mapVersion()) throw Error('Carte modifiée');
      const r=measure(f,ways,now,changed?old:null,job.radius);
      computed[f.code]=r;
      if (Math.abs(r.gain)>.001) {
        touched.add(group(f.code,job.hk));
        results.push(r);
      }
    } catch (e) {
      signal.throwIfAborted();
      failed.push(f.nom);
    }
    if (performance.now()-tick>40) {
      await new Promise(resolve=>setTimeout(resolve,0));
      tick=performance.now();
    }
  }
  // Compute the changed towns first so their gains appear while totals are loading.
  for (const [i,f] of first.entries()) {
    progress({message:'Comparaison · '+(i+1)+'/'+first.length+' · '+f.nom,results});
    await run(f,true);
    if (failed.length>=3 && !results.length) throw Error('Cartes indisponibles');
  }
  const totals={};
  for (const key of touched) {
    const members=groups.get(key);
    const rest=members.filter(f=>!computed[f.code] && !failed.includes(f.nom));
    let failures=0;
    for (const [i,f] of rest.entries()) {
      if (i%5===0 || job.hk) progress({message:key+' · '+(i+1)+'/'+rest.length,results,totals});
      await run(f,false);
      if (!computed[f.code] && ++failures>=3) break;
    }
    if (members.every(f=>computed[f.code])) totals[key]=summary(members.map(f=>computed[f.code]));
  }
  return {results,totals,failed,computed,version};
}

const num = (v,places=2)=>v.toLocaleString('fr-FR',{maximumFractionDigits:places});
const signed = (v,places)=> (v<0?'−':'+')+num(Math.abs(v),places);
export function distance(m) {
  if (Math.abs(m)<1) return m<0?'−<1 m':'+<1 m';
  return Math.abs(m)<1000 ? signed(m,0)+' m' : signed(m/1000,2)+' km';
}
export function points(r) {
  const p=100*r.gain/r.total;
  return signed(p,Math.abs(p)<.01?5:2)+' pt'+(Math.abs(p)>1?'s':'')+' → '+percentText(r.done/r.total)+' %';
}

export function initJournal({$,esc,rpc,toast},state,conquest,hk) {
  const box=$('#journalDialog'), content=$('#journalBody'), trigger=$('#journalOpen');
  let task, shown, browsing=false, currentEntry;
  const label=entry=>new Date(entry.date).toLocaleString('fr-FR',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})+
    ' · '+(entry.hk?'Hong Kong':'Île-de-France');
  const stop=()=>{task?.abort();task=null;};
  function show(entry,open=false) {
    if (!open && (browsing || shown!==entry.id)) return;
    browsing=false; shown=entry.id;
    const rows=entry.results||[], sums=entry.totals||{}, groups=new Map();
    for (const r of rows.slice().sort((a,b)=>b.gain-a.gain)) {
      const k=group(r.code,entry.hk);
      if (!groups.has(k)) groups.set(k,[]);
      groups.get(k).push(r);
    }
    const gain=summary(rows).gain;
    const measureLine=r=>`<span>${esc(points(r))}</span><b>${esc(distance(r.gain))}</b>`;
    content.innerHTML=`<small>${esc(label(entry))}</small>
      ${rows.length?`<div class="jourGain">${esc(distance(gain))}</div>
        <div>${gain>=0?'de rues supplémentaires':'de rues par rapport à l’import précédent'} · ${rows.length} ${entry.hk?'district':'commune'}${rows.length>1?'s':''}</div>`:''}
      <p class="muted small" role="status">${esc(entry.message||'')}</p>
      ${[...groups].map(([key,items])=>`<section class="jourGroup"><h3>${esc(key)}</h3>
        <div class="jourLine">${sums[key]?measureLine(sums[key]):`<span>${entry.running?'Calcul du total…':'Total incomplet'}</span><b>${esc(distance(summary(items).gain))}</b>`}</div>
        ${items.map(r=>`<div class="jourTown">${esc(r.name)}<div class="jourLine">${measureLine(r)}</div></div>`).join('')}</section>`).join('')}
      ${entry.failed?.length?`<p class="muted small">Cartes manquantes · ${entry.failed.map(esc).join(', ')}</p>`:''}
      ${entry.retry && entry.id===state.fogMeta?.journalId && entry.hk===hk?'<button id="journalRetry" class="btn small">Reprendre le calcul</button>':''}
      ${entry.method===METHOD ? '' : '<p class="muted small">Bilan avec des réglages différents.</p>'}
      <p class="muted small">Évolution du pourcentage de rues couvertes depuis l’import précédent. Les kilomètres mesurent la variation de couverture des rues. Chaque rue compte une seule fois.</p>`;
    const retry=$('#journalRetry');
    if (retry) retry.onclick=()=>resume(true);
    if (open && !box.open) box.showModal();
  }
  async function history() {
    browsing=true; shown=null;
    const records=await idbGet('journal')||[];
    if (!browsing) return;
    const list=currentEntry?[currentEntry,...records.filter(r=>r.id!==currentEntry.id)]:records;
    content.innerHTML='<p class="muted small">Enregistré automatiquement sur cet appareil.</p>'+
      (list.map((r,i)=>`<button class="jourItem" data-entry="${i}"><span>${esc(label(r))}</span><b>${r.results?.length?esc(distance(summary(r.results).gain)):r.running?'En cours':r.retry?'Incomplet':'Voir'}</b></button>`).join('')||
      '<p>Ton prochain import sera comparé aux traces déjà enregistrées.</p>');
    content.querySelectorAll('[data-entry]').forEach(b=>b.onclick=()=>show(list[+b.dataset.entry],true));
    if (!box.open) box.showModal();
  }
  trigger.onclick=history;
  $('#journalHistory').onclick=history;
  $('#journalClose').onclick=()=>box.close();
  box.onclose=()=>{browsing=false;shown=null;};

  async function run(job,open=true) {
    stop();
    const ctrl=task=new AbortController();
    const {id,date}=job;
    let checkpoint=false;
    const entry=currentEntry={id,date,hk,method:METHOD,running:true,message:'Comparaison des traces…'};
    show(entry,open);
    const valid=()=>task===ctrl && !state.wiping && id===state.fogMeta?.journalId;
    try {
      const r=await rpc('journal',job,p=>{
        if (!valid()) return;
        Object.assign(entry,p); show(entry);
        if (!checkpoint && p.totals && p.results.length) {
          checkpoint=true;
          saveReport({...entry,retry:true,running:false,message:'Totaux en attente.'}).catch(()=>{});
        }
      },[],ctrl.signal);
      if (!valid()) return;
      const retry=!!r.failed.length;
      Object.assign(entry,{results:r.results,totals:r.totals,failed:r.failed,retry,
        message:retry?'Bilan partiel. Certaines cartes sont indisponibles.':!r.results.length?'Aucune variation de couverture des rues dans cette région.':r.results.some(row=>row.gain<0)?'Certaines rues ne figurent plus dans les traces importées.':''});
      if (job.radius===state.radius) conquest.applyJournal(r.computed,r.version,id).catch(()=>{});
      if (!retry && !hk) await putRequired('journalIndex',{method:METHOD,id,radius:job.radius,version:r.version,rows:r.computed}).catch(()=>{});
    } catch {
      if (!valid()) return;
      entry.retry=true; entry.message='Calcul incomplet. Vérifie ta connexion puis réessaie.';
    }
    if (!valid()) return;
    entry.running=false;
    try {
      await saveReport(entry);
    } catch { entry.message+=' Sauvegarde locale indisponible.'; }
    if (!valid()) return;
    task=null; show(entry);
    if (!box.open) toast('Bilan disponible dans Données.');
  }
  async function resume(open) {
    const job=await idbGet('journalPending');
    if (job && job.hk===hk && job.id===state.fogMeta?.journalId && !task) run(job,open);
  }
  return {run,resume,stop};
}
