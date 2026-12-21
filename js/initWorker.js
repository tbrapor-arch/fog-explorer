export function initWorker(hk = false, former = false, options = {}) {
  // ---------------- worker: all the heavy computing happens there, the map stays fluid ----------------
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  let rid = 0; const pending = new Map();
  worker.onmessage = e => {
    const { id, ok, err, prog } = e.data, p = pending.get(id);
    if (!p) return;
    if (prog) { p.onProg?.(...prog); return; }
    pending.delete(id); p.cleanup();
    if (err !== undefined) p.rej(new Error(err)); else p.res(ok);
  };
  let failure;
  worker.onerror = worker.onmessageerror = () => {
    failure = new Error("Calcul indisponible. Recharge la page.");
    for (const p of pending.values()) { p.cleanup(); p.rej(failure); }
    pending.clear();
  };
  function rpc(fn, arg, onProg, transfer = [], signal) {
    if (failure) return Promise.reject(failure);
    return new Promise((res, rej) => {
      const id = ++rid;
      signal?.throwIfAborted();
      const cancel = () => {
        pending.delete(id);
        worker.postMessage({ cancel: id });
        rej(signal.reason);
      };
      const cleanup = () => signal?.removeEventListener('abort', cancel);
      signal?.addEventListener('abort', cancel, { once: true });
      pending.set(id, { res, rej, onProg, cleanup });
      try { worker.postMessage({ id, fn, arg }, transfer); }
      catch (e) { cleanup(); pending.delete(id); rej(e); }
    });
  }
  rpc('init', { base: document.baseURI, hk, former, options }).catch(e => { failure = e; });
  return { rpc };
}
