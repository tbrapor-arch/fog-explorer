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
  let failure;
  worker.onerror = worker.onmessageerror = () => {
    failure = new Error("Calcul indisponible. Recharge la page.");
    for (const p of pending.values()) p.rej(failure);
    pending.clear();
  };
  function rpc(fn, arg, onProg, transfer = []) {
    if (failure) return Promise.reject(failure);
    return new Promise((res, rej) => {
      const id = ++rid;
      pending.set(id, { res, rej, onProg });
      try { worker.postMessage({ id, fn, arg }, transfer); }
      catch (e) { pending.delete(id); rej(e); }
    });
  }
  rpc('init', { base: document.baseURI }).catch(e => { failure = e; });
  return { rpc };
}
