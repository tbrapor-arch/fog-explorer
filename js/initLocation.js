export function initLocation({ map, $, css, toast, chip, fogStatus }) {
  // ---------------- my position (stays in this device) ----------------
  let watchId = null, me = null, meMarker = null, meAcc = null, follow = false;
  function showMe(p) {
    me = { ll: [p.coords.longitude, p.coords.latitude], acc: p.coords.accuracy, t: Date.now() };
    const at = [me.ll[1], me.ll[0]];
    if (!meMarker) {
      map.createPane('me').style.zIndex = 640;
      meAcc = L.circle(at, { pane: 'me', radius: me.acc, color: css('--done'), weight: 1, opacity: .5, fillOpacity: .12, interactive: false }).addTo(map);
      meMarker = L.marker(at, { pane: 'me', interactive: false, icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }) }).addTo(map);
    } else { meMarker.setLatLng(at); meAcc.setLatLng(at).setRadius(me.acc); }
    if (follow) { follow = false; map.setView(at, Math.max(map.getZoom(), 16)); }
    $('#locBtn').classList.remove('wait');
  }
  function stopWatch() {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null; me = null; meMarker?.remove(); meAcc?.remove(); meMarker = meAcc = null;
    $('#locBtn').setAttribute('aria-pressed', false); $('#locBtn').classList.remove('wait');
  }
  function startWatch() {
    if (!navigator.geolocation) { toast('Géolocalisation non disponible.', true); return; }
    follow = true; $('#locBtn').setAttribute('aria-pressed', true); $('#locBtn').classList.add('wait');
    watchId = navigator.geolocation.watchPosition(showMe, () => { stopWatch(); toast('Position refusée ou indisponible.', true); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }
  $('#locBtn').onclick = () => {
    if (watchId === null) { startWatch(); return; }
    if (me && map.distance(map.getCenter(), [me.ll[1], me.ll[0]]) > 60) map.setView([me.ll[1], me.ll[0]], Math.max(map.getZoom(), 16));
    else stopWatch();
  };
  // no GPS while the app is in the background
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = -1; }
    else if (!document.hidden && watchId === -1) watchId = navigator.geolocation.watchPosition(showMe, () => stopWatch(), { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  });
  function locate(cb, active = () => true, onFailure) {
    if (me && Date.now() - me.t < 15000) { cb(me.ll); return; }
    const fail = () => {
      if (!active()) return;
      if (onFailure) onFailure(); else fogStatus();
      toast('GPS indisponible. Vérifie la permission ou choisis un point sur la carte.', true);
    };
    if (!navigator.geolocation) return fail();
    if (!onFailure) chip('Localisation…', 'busy');
    navigator.geolocation.getCurrentPosition(p => {
      if (!active()) return;
      if (!onFailure) fogStatus();
      cb([p.coords.longitude, p.coords.latitude]);
    }, fail, { enableHighAccuracy: true, timeout: 15000 });
  }
  return { locate, stopWatch };
}
