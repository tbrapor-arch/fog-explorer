export function initSheet({ map, $, phone }) {
  // ---------------- sheet: three heights on a phone, dragged by its head ----------------
  const sheetEl = $('#sheet'), headEl = $('#head');
  const navH = () => $('.nav').offsetHeight;
  const SNAP = {
    peek: () => headEl.offsetHeight + 1,
    half: () => Math.round(innerHeight * 0.44),
    full: () => Math.max(Math.round(innerHeight * 0.5), innerHeight - navH() - 70),
  };
  let sheetAt = 'half';
  function setSheet(at) { sheetAt = at; sheetEl.style.setProperty('--sheet-h', SNAP[at]() + 'px'); }
  const sheetPeek = () => { if (phone()) setSheet('peek'); };
  const sheetOpen = () => { if (sheetAt === 'peek') setSheet('half'); };
  {
    let d = null;
    headEl.addEventListener('pointerdown', e => {
      if (!phone()) return;
      d = { y: e.clientY, h: sheetEl.offsetHeight, t: performance.now(), moved: false, last: e.clientY, lastT: performance.now(), v: 0 };
      headEl.setPointerCapture(e.pointerId); sheetEl.classList.add('drag');
    });
    headEl.addEventListener('pointermove', e => {
      if (!d) return;
      const dy = e.clientY - d.y, now = performance.now();
      if (Math.abs(dy) > 5) d.moved = true;
      if (now > d.lastT) d.v = (e.clientY - d.last) / (now - d.lastT);
      d.last = e.clientY; d.lastT = now;
      sheetEl.style.setProperty('--sheet-h', Math.max(SNAP.peek(), Math.min(SNAP.full(), d.h - dy)) + 'px');
    });
    const end = () => {
      if (!d) return;
      sheetEl.classList.remove('drag');
      const order = ['peek', 'half', 'full'], i = order.indexOf(sheetAt);
      if (!d.moved) setSheet(sheetAt === 'peek' ? 'half' : sheetAt === 'half' ? 'peek' : 'half');
      else if (Math.abs(d.v) > 0.45) setSheet(order[Math.max(0, Math.min(2, i + (d.v < 0 ? 1 : -1)))]);
      else { const h = sheetEl.offsetHeight; setSheet(order.reduce((a, b) => Math.abs(SNAP[b]() - h) < Math.abs(SNAP[a]() - h) ? b : a)); }
      d = null;
    };
    headEl.addEventListener('pointerup', end); headEl.addEventListener('pointercancel', end);
    headEl.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheet(sheetAt === 'peek' ? 'half' : 'peek'); } });
    addEventListener('resize', () => setSheet(sheetAt));
    setSheet('half');
  }

  // fit bounds in the part of the map not covered by the panel
  function fit(bounds, maxZoom = 18) {
    if (!bounds.isValid()) return;
    const opts = phone() ? { paddingTopLeft: [20, 100], paddingBottomRight: [20, Math.min(SNAP[sheetAt](), SNAP.half()) + navH() + 16] }
      : { paddingTopLeft: [410, 30], paddingBottomRight: [30, 30] };
    map.fitBounds(bounds, { ...opts, maxZoom });
  }
  return { setSheet, sheetPeek, sheetOpen, fit, get at() { return sheetAt; } };
}
