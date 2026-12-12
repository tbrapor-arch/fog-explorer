export function initWorker() {
  // ---------------- worker: all the heavy computing happens there, the map stays fluid ----------------
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  let rid = 0; const pending = new Map();
  worker.onmessage = e => {
    const { id, ok, err, prog } = e.data, p = pending.get(id);
    if (!p) return;
    if (prog) { p.onProg?.(...prog); return; }
    pending.delete(id);
    if (err !== undefined) p.rej(new Error(err)); else p.res(ok);
  };
  worker.onerror = () => { for (const p of pending.values()) p.rej(new Error("Le calcul n'a pas pu démarrer. Recharge la page.")); pending.clear(); };
  const rpc = (fn, arg, onProg) => new Promise((res, rej) => { const id = ++rid; pending.set(id, { res, rej, onProg }); worker.postMessage({ id, fn, arg }); });
  rpc('init', { base: document.baseURI });
  return { rpc };
}
