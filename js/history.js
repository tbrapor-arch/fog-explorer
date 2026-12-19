import { regionKey } from './data.js';
import { ls } from './store.js';
export function initHistory({ $, esc, levelOf, lvDot, openCommune, state }) {
  function read() {
    try {
      const list = JSON.parse(ls.get(regionKey('recents')) || '[]');
      return list.filter(x => x?.code && x.nom);
    } catch { return []; }
  }
  function addRecent(f) {
    let r = read();
    r = [{ code: f.code, nom: f.nom }, ...r.filter(x => x.code !== f.code)].slice(0, 6);
    ls.set(regionKey('recents'), JSON.stringify(r)); drawRecents();
  }
  function drawRecents() {
    let r = read();
    r = r.filter(x => x.code !== state.current?.code);
    const el = $('#recents'); el.hidden = !r.length;
    el.innerHTML = r.map(x => `<button data-code="${esc(x.code)}">${lvDot(levelOf(x.code))}${esc(x.nom)}</button>`).join('');
  }
  $('#recents').onclick = e => { const b = e.target.closest('button[data-code]'); if (b) openCommune(b.dataset.code); };
  return { addRecent, drawRecents };
}
