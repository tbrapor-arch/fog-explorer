// Local-only storage (IndexedDB in this browser). Nothing here ever leaves the device.
// One connection is kept open and shared: opening a new one for every read was a large
// part of the app's sluggishness.
const DB = 'fog-explorer', STORE = 'kv';

let dbp = null;
function open() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => {
      const db = r.result;
      db.onversionchange = db.onclose = () => { try { db.close(); } catch (e) {} dbp = null; };
      res(db);
    };
    r.onerror = () => { dbp = null; rej(r.error); };
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    let t;
    try { t = db.transaction(STORE, mode); } catch (e) { dbp = null; rej(e); return; }
    let out;
    try { out = fn(t.objectStore(STORE)); }
    catch (e) { t.abort(); rej(e); return; }
    t.oncomplete = () => res(out?.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
export const idbGet = k => tx('readonly', s => s.get(k)).catch(() => undefined);
export const putRequired = (k, v) => tx('readwrite', s => s.put(v, k));
export const idbSet = (k, v) => putRequired(k, v).catch(() => undefined);
export const idbDel = k => tx('readwrite', s => s.delete(k)).catch(() => undefined);
// several keys in one transaction (much faster than one transaction per key)
export const idbGetMany = keys => tx('readonly', s => { const out = { result: new Array(keys.length) }; keys.forEach((k, i) => { s.get(k).onsuccess = e => (out.result[i] = e.target.result); }); return out; }).catch(() => keys.map(() => undefined));
// walks every key starting with `prefix`; fn(key, value, cursor) may call cursor.delete() or store.put()
export const idbEach = (prefix, fn) => tx('readwrite', s => {
  const r = s.openCursor(IDBKeyRange.bound(prefix, prefix + '￿'));
  r.onsuccess = () => { const c = r.result; if (!c) return; fn(c.key, c.value, c, s); c.continue(); };
}).catch(() => undefined);
export async function closeDb() { if (dbp) { try { (await dbp).close(); } catch (e) {} dbp = null; } }
// A Dropbox revision is valid only for the traces committed alongside it.
export const saveTraces = (snapshot, cache, job) => tx('readwrite', s => {
  s.put(snapshot, 'fog');
  if (job) {
    s.put(job, 'journalPending');
    const req=s.get('journal');
    req.onsuccess=()=>s.put([{id:job.id,date:job.date,hk:job.hk,retry:true,
      message:'Calcul interrompu avant la fin du bilan.'},...(req.result||[])], 'journal');
  }
  if (cache) s.put(cache, 'dbxCache');
  else s.delete('dbxCache');
});

const preferences = ['tol', 'base', 'charm', 'fogStyle', 'fogStyle2', 'conqDept', 'conqView',
  'lastCommune', 'recents', 'allDownloaded', 'dbx_auto', 'dbx_folder', 'dbx_key', 'dbx_refresh', 'dbxLast'];
const prefix = 'fog-explorer:';
// Migrate the original unprefixed preferences once, before the first read.
// Leave generic keys alone if their values do not match Fog Explorer.
function migratePreferences() {
  try {
    if (localStorage.getItem(prefix + 'migrated')) return;
    for (const k of preferences) {
      const v = localStorage.getItem(k);
      if (v === null) continue;
      if (k === 'base' && !['epure', 'osmfr', 'osm'].includes(v)) continue;
      if (k === 'tol' && !/^[1-4]$/.test(v)) continue;
      if (k === 'charm' && !/^[01]$/.test(v)) continue;
      if (k === 'recents') {
        try {
          const recent = JSON.parse(v);
          if (!Array.isArray(recent) || !recent.every(x => x?.code && x.nom)) continue;
        } catch { continue; }
      }
      localStorage.setItem(prefix + k, v);
      localStorage.removeItem(k);
    }
    localStorage.setItem(prefix + 'migrated', '1');
  } catch { /* Web Storage unavailable */ }
}
if (typeof document !== 'undefined') migratePreferences();

export async function wipeAll() {
  // GitHub Pages apps share Web Storage. Only the IndexedDB store is private to this app.
  await tx('readwrite', s => s.clear());
  for (const k of [...preferences, 'region', 'hk:lastCommune', 'hk:recents']) localStorage.removeItem(prefix + k);
  for (const k of ['dbx_verifier', 'dbx_state']) sessionStorage.removeItem(k);
}
export const ls = {
  get(k) { try { return localStorage.getItem(prefix + k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(prefix + k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(prefix + k); } catch (e) {} },
};

// A delayed result must never delete a newer import's recovery data.
export function saveReport(entry) {
  return tx('readwrite', s => {
    const req=s.get('journal');
    req.onsuccess=()=>{
      const list=req.result||[];
      const i=list.findIndex(r=>r.id===entry.id);
      if (i<0) return;
      list[i]=entry;
      s.put(list,'journal');
      if (!entry.retry) {
        const pending=s.get('journalPending');
        pending.onsuccess=()=>{ if (pending.result?.id===entry.id) s.delete('journalPending'); };
      }
    };
  });
}
