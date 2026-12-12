// Explicit offline downloads must survive a read-back from IndexedDB. A previous
// month's data may help normal browsing but cannot count as a successful update.
import { idbGet, putRequired, ls } from './store.js';
import { gunzipJSON } from './streets.js';

function entries(m, keys) {
  const files = (keys || Object.keys(m.tiles)).map(k => ({
    key: 'tile:' + k, path: 't/' + k + '.json.gz', date: m.date, bytes: m.tiles[k],
  }));
  if (!keys) {
    files.push({ key: 'stations', path: 'stations.json.gz', date: m.date });
    if (m.communes) files.push({ key: 'communes', path: 'communes.json.gz', ...m.communes });
  }
  return files;
}

async function valid(m, file, record) {
  if (record?.d !== file.date || !(record.b instanceof Uint8Array)) return false;
  const bytes = record.b;
  try {
    const expected = m.sha256?.[file.path];
    if (expected && bytes[0] === 31 && bytes[1] === 139) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      return Array.from(digest, x => x.toString(16).padStart(2, '0')).join('') === expected;
    }
    // Older manifests and servers which decompress the file in transit.
    if (file.bytes && bytes[0] === 31 && bytes.length !== file.bytes) return false;
    const value = await gunzipJSON(bytes);
    if (file.key === 'stations') return Array.isArray(value) && value.length === m.stations;
    if (file.key === 'communes') return value.date === file.date && value.c?.length === file.n;
    return Array.isArray(value.w) && Array.isArray(value.h) && Array.isArray(value.n);
  } catch { return false; }
}

export async function checkMaps(m, { repair = false, keys, progress = () => {} } = {}) {
  const files = entries(m, keys);
  let next = 0, done = 0, missing = 0, failure;
  async function work() {
    while (!failure && next < files.length) {
      const file = files[next++];
      try {
        if (!await valid(m, file, await idbGet(file.key))) {
          if (!repair) missing++;
          else {
            const response = await fetch('data/' + file.path, { cache: 'reload' });
            if (!response.ok) throw new Error('Données indisponibles. Vérifie ta connexion.');
            const record = { d: file.date, b: new Uint8Array(await response.arrayBuffer()) };
            if (!await valid(m, file, record)) throw new Error('Fichier cartographique invalide. Réessaie après la mise à jour.');
            await putRequired(file.key, record);
            if (!await valid(m, file, await idbGet(file.key))) throw new Error('Impossible de relire la carte enregistrée.');
          }
        }
        progress(++done, files.length);
      } catch (e) { failure ||= e; }
    }
  }
  await Promise.all(Array.from({ length: 4 }, work));
  if (failure) throw failure;
  return missing;
}

export function initOffline({ data, $, toast, locate, padBbox }) {
  const info = $('#dataInfo'), btn = $('#dlAll'), check = $('#checkMaps'), local = $('#prefetch');
  let busy = false;
  async function update(repair = false, verify = false) {
    if (busy) return;
    busy = true;
    const m = await data.getManifest();
    if (!m) {
      info.textContent = 'Rues à la demande via OpenStreetMap. Les cartes régionales sont indisponibles.';
      btn.hidden = check.hidden = true;
      busy = false;
      return;
    }
    const previous = ls.get('allDownloaded'), mb = (m.bytes / 1e6).toFixed(0);
    const summary = `${m.ways.toLocaleString('fr-FR')} voies · rues du ${new Date(m.date).toLocaleDateString('fr-FR')} · ${mb} Mo. `;
    btn.hidden = check.hidden = false;
    btn.disabled = check.disabled = local.disabled = true;
    let complete = false;
    try {
      if (repair || verify || previous === m.date) {
        if (repair) await navigator.storage?.persist?.().catch(() => {});
        const missing = await checkMaps(m, { repair, progress: (d, t) => {
          info.textContent = summary + (repair ? 'Téléchargement et vérification' : 'Vérification') + `… ${d}/${t}`;
        } });
        complete = !missing;
        if (missing) {
          ls.del('allDownloaded');
          info.textContent = summary + `Fichiers absents ou invalides : ${missing}. Relance le téléchargement pour les réparer.`;
        } else {
          ls.set('allDownloaded', m.date);
          info.textContent = summary + 'Rues et gares vérifiées hors ligne. ' +
            (m.communes ? 'Limites des communes vérifiées. ' : 'Limites des communes indisponibles dans ce lot. ') +
            'Le fond de carte nécessite une connexion.';
        }
      } else info.textContent = summary + (previous ? 'Une mise à jour est disponible.' : 'Chaque zone consultée est gardée sur ce téléphone.');
    } catch (e) {
      ls.del('allDownloaded');
      info.textContent = summary + 'Téléchargement incomplet. Tu peux reprendre sans tout recharger.';
      toast(e.name === 'QuotaExceededError' ? 'Espace insuffisant sur cet appareil.' : e.message, true);
    } finally {
      btn.hidden = complete;
      btn.textContent = previous || verify || repair ? 'Mettre à jour ou réparer les cartes' : `Tout garder sur ce téléphone (${mb} Mo)`;
      btn.disabled = check.disabled = local.disabled = busy = false;
      if (m !== await data.getManifest()) update();
    }
  }
  btn.onclick = () => update(true);
  check.onclick = () => update(false, true);
  data.onDataUpdate(() => update());
  update();
  local.onclick = () => locate(async ll => {
    if (busy) return;
    busy = btn.disabled = check.disabled = local.disabled = true;
    try {
      const m = await data.getManifest();
      if (!m) throw new Error('Cartes régionales indisponibles.');
      const keys = data.regionalTiles(padBbox([ll], 5000), m);
      if (!keys.length) throw new Error('Aucune zone disponible ici.');
      await checkMaps(m, { keys, repair: true, progress: (d, t) => (local.textContent = `Vérification… ${d}/${t}`) });
      local.textContent = 'Rues à 5 km autour de toi vérifiées';
    } catch (e) { local.textContent = 'Réessayer'; toast(e.message, true); }
    finally { busy = btn.disabled = check.disabled = local.disabled = false; }
  });
}
