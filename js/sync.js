import { fogFromSnapshot } from './fog.js';
import { ls, idbGet } from './store.js';
import * as dbx from './dropbox.js';
export function initSync({ $, state, chip, toast, fogStatus, setFog, startCommune, esc }) {
  let importing = false;
  function lockImport(busy) {
    importing = busy;
    for (const id of ['fileIn', 'dbxSync', 'dbxOff', 'wipeYes']) $('#' + id).disabled = busy;
  }
  // ---------------- data: file + Dropbox ----------------
  $('#fileIn').onchange = async e => {
    const f = e.target.files[0]; if (!f || importing || state.wiping) return;
    lockImport(true);
    chip('Lecture du snapshot…', 'busy');
    try {
      const fg = await fogFromSnapshot(await f.arrayBuffer());
      await setFog(fg, { source: f.name, date: f.lastModified });
      toast('Traces chargées.');
      if (!state.current) startCommune();
    } catch (err) { toast(err.message, true); fogStatus(); }
    finally { lockImport(false); e.target.value = ''; }
  };

  $('#redir').textContent = dbx.redirectUri();
  $('#dbxKey').value = dbx.appKey(); $('#dbxFolder').value = dbx.folder();
  $('#dbxAuto').checked = ls.get('dbx_auto') !== '0';
  $('#dbxKey').onchange = e => dbx.setAppKey(e.target.value);
  $('#dbxFolder').onchange = e => dbx.setFolder(e.target.value);
  $('#dbxAuto').onchange = e => ls.set('dbx_auto', e.target.checked ? '1' : '0');
  function dbxUi() {
    const on = dbx.isConnected();
    if (on && ls.get('dbxLast')) $('#dbxStatus').innerHTML = ls.get('dbxLast'); else $('#dbxStatus').textContent = on ? 'Connecté à Dropbox (lecture seule).' : 'Non connecté.';
    $('#dbxConnect').hidden = on; $('#dbxSync').hidden = !on; $('#dbxOff').hidden = !on;
  }
  $('#dbxConnect').onclick = async () => { dbx.setAppKey($('#dbxKey').value); try { await dbx.connect(); } catch (e) { toast(e.message, true); } };
  $('#dbxOff').onclick = async () => { await dbx.disconnect(); dbxUi(); toast('Dropbox déconnecté.'); };
  $('#dbxSync').onclick = () => syncDropbox();
  async function syncDropbox() {
    if (importing || state.wiping) return;
    lockImport(true);
    chip('Synchro Dropbox…', 'busy');
    try {
      const cache = state.fogMeta?.dropbox ? await idbGet('dbxCache') || {} : {};
      const r = await dbx.sync(cache, msg => chip(msg, 'busy'));
      $('#dbxFolder').value = dbx.folder();
      if (r.unchanged) { fogStatus(); }
      else {
        const had = !!state.fog;
        await setFog(r.fog, { source: 'Dropbox, ' + r.source, date: r.date, dropbox: true }, r.cache);
        if (!had && !state.current) startCommune();
      }
      const when = new Date(r.date).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
      $('#dbxStatus').innerHTML = r.kind === 'sync'
        ? `Connecté · <b>synchro automatique active</b> : je lis les fichiers de synchro de Fog of World (dernière modification ${when}).<br><small>Dossiers vus : ${(r.dirs || []).map(esc).join(' · ')}</small>`
        : `Connecté · <b>synchro automatique pas encore active</b> : je n'ai trouvé que des snapshots manuels dans « ${esc(r.folder)} » (dernier : ${when}). Active la synchro Dropbox dans Fog of World (onglet nuage) pour que tout se mette à jour seul.<br><small>Dossiers vus : ${(r.dirs || []).map(esc).join(' · ')}</small>`;
      ls.set('dbxLast', $('#dbxStatus').innerHTML);
      if (!r.unchanged) toast(r.kind === 'sync' ? 'Nouvelles traces reçues (synchro auto Dropbox).' : 'Traces chargées depuis le dernier snapshot Dropbox.');
    } catch (e) { toast(e.message, true); fogStatus(); dbxUi(); }
    finally { lockImport(false); }
  }
  return { dbxUi, syncDropbox, get importing() { return importing; } };
}
