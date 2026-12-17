{
const $ = id => document.getElementById(id);
const LS = 'wheresThat.v1';
const defaults = { eyeOv: '', maxKm: 150, fov: 68, units: /^en-(US|LR|MM)/.test(navigator.language) ? 'imp' : 'met', dec: '', lock: false, manual: false, cal: 0, calAt: 0 };
let cfg = { ...defaults };
try { Object.assign(cfg, JSON.parse(localStorage.getItem(LS) || '{}')); } catch (e) {}
const save = () => { try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch (e) {} };

// live sensor state
const S = { R: null, offset: null, compass: null, compassAcc: null, abs: false, oriAt: 0,
  lat: null, lon: null, acc: null, decl: 0, manualPos: false };
const T = makeTerrain(url => new Promise((res, rej) => {
  const img = new Image(); img.crossOrigin = 'anonymous';
  img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0); res(x.getImageData(0, 0, 256, 256).data); };
  img.onerror = rej; setTimeout(rej, 20000); img.src = url;
}));

/* ---------- height: GPS altitude minus terrain, averaged ---------- */
const alts = [];                      // recent {alt, acc}
const iOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function eyeInfo() {
  if (cfg.eyeOv !== '' && isFinite(+cfg.eyeOv)) return { h: +cfg.eyeOv, src: 'set by you', acc: 0 };
  const g = S.lat != null ? T.elev(S.lat, S.lon) : NaN;
  const hc = cfg.hCal;      // height measured by sighting a spot on the ground
  if (hc && S.lat != null && distance(hc.lat, hc.lon, S.lat, S.lon) < 120) return { h: hc.h, src: 'measured', acc: hc.acc, ground: g };
  const B = bldg.h > 0 ? bldg.h : null;          // height of the building you are in (map data)
  if (alts.length && isFinite(g)) {
    // robust average: drop readings far from the median, weight the rest by accuracy
    const sorted = alts.map(r => r.alt).sort((a, b) => a - b), med = sorted[sorted.length >> 1];
    let w = 0, s = 0;
    for (const r of alts) { if (Math.abs(r.alt - med) > Math.max(15, 2 * r.acc)) continue; const k = 1 / (r.acc * r.acc); w += k; s += k * r.alt; }
    if (!w) { w = 1; s = med; }
    const alt = s / w, acc = Math.max(3, Math.sqrt(1 / w));
    let h = alt - Math.max(0, g) + 1.2;
    if (B) h = Math.min(h, B + 2);               // cannot be above your own roof
    return { h: Math.max(1.6, h), src: 'GPS', acc, ground: g, B };
  }
  if (B && B > 8) return { h: B / 2, src: 'building', acc: B / 2, ground: g, B };   // somewhere inside a tall building
  return { h: 1.6, src: 'estimate', acc: 0, ground: g };
}

/* building at your position from OpenStreetMap (height or number of floors) */
const bldg = { h: 0, at: null, busy: false };
async function lookBuilding(lat, lon) {
  if (bldg.busy || (bldg.at && distance(bldg.at[0], bldg.at[1], lat, lon) < 60)) return;
  bldg.busy = true; bldg.at = [lat, lon];
  try {
    const q = `[out:json][timeout:10];way["building"](around:12,${lat.toFixed(6)},${lon.toFixed(6)});out tags 10;`;
    const r = await fetch('https://overpass-api.de/api/interpreter?data=' + encodeURIComponent(q));
    const j = await r.json(); let best = 0;
    for (const e of j.elements || []) {
      const tg = e.tags || {}, hh = parseFloat(String(tg.height || '').replace(',', '.'));
      const lv = parseFloat(tg['building:levels']);
      const v = isFinite(hh) && hh > 0 ? hh : isFinite(lv) && lv > 0 ? lv * 3.3 + 2 : 0;
      best = Math.max(best, v);
    }
    bldg.h = best;
  } catch (e) { bldg.at = null; }
  bldg.busy = false;
}

/* ---------- formatting ---------- */
const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const card = a => DIRS[Math.round(wrap360(a) / 22.5) % 16];
const imp = () => cfg.units === 'imp';
const fmtD = m => imp() ? (m < 1609 ? Math.round(m * 3.281).toLocaleString() + ' ft' : (m / 1609.344).toFixed(m < 16093 ? 2 : 1) + ' mi')
  : (m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' km');
const fmtH = m => imp() ? Math.round(m * 3.281).toLocaleString() + ' ft' : Math.round(m).toLocaleString() + ' m';
let toastT;
function toast(msg, ms = 3200) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', ms); }

/* ---------- orientation ---------- */
const decl = () => cfg.dec !== '' && isFinite(+cfg.dec) ? +cfg.dec : S.decl;
function onOri(e, absolute) {
  if (e.alpha == null || cfg.manual) return;
  if (!absolute && S.abs && e.webkitCompassHeading == null) return;   // prefer the absolute stream on Android
  if (absolute) S.abs = true;
  S.R = rotMat(e.alpha, e.beta, e.gamma); S.oriAt = performance.now();
  if (e.webkitCompassHeading != null && e.webkitCompassHeading >= 0) {     // iPhone: magnetic heading + gyro frame
    S.compassAcc = e.webkitCompassAccuracy;
    if (cfg.lock && cfg.calAt && S.offset != null) return;
    const cam = azEl(mulMV(S.R, [0, 0, -1]));
    const ref = Math.abs(cam.el) < 50 ? cam.az : azEl(mulMV(S.R, [0, 1, 0])).az;
    const m = wrap180(e.webkitCompassHeading - ref);
    S.offset = S.offset == null ? m : wrap180(S.offset + 0.06 * wrap180(m - S.offset));
  } else if (absolute) { S.offset = 0; S.compassAcc = null; }
}
addEventListener('deviceorientationabsolute', e => onOri(e, true));
addEventListener('deviceorientation', e => onOri(e, false));

// current rotation matrix + heading offset (sensor or manual)
function pose() {
  if (cfg.manual) {
    // manual: upright phone, heading/tilt from sliders, expressed as true bearing
    return { R: rotMat(-(+$('mHdg').value), 90 + (+$('mPit').value), 0), off: 0, manual: true };
  }
  if (!S.R) return null;
  return { R: S.R, off: (S.offset || 0) + decl() + (cfg.cal || 0) };
}
function screenAngle() { return (screen.orientation && screen.orientation.angle) ?? (window.orientation || 0); }

/* ---------- camera ---------- */
const video = $('video'), cam = $('cam'), frozen = $('frozen');
let frozenSnap = null;
function viewGeom() {
  const W = video.videoWidth || innerWidth, H = video.videoHeight || innerHeight;
  const vw = cam.clientWidth, vh = cam.clientHeight, s = Math.max(vw / W, vh / H);
  return { W, H, vw, vh, s };
}
function snapshot() {
  const p = pose(); if (!p) return null;
  return { ...p, angle: screenAngle(), g: viewGeom() };
}
// screen point -> true azimuth & elevation
function aim(snap, x, y) {
  const { W, H, vw, vh, s } = snap.g;
  const f = (Math.max(W, H) / 2) / Math.tan(cfg.fov / 2 * D2R);
  const a = (x - vw / 2) / s, b = -(y - vh / 2) / s;
  const r = azEl(mulMV(snap.R, screenRay(a, b, f, snap.manual ? 0 : snap.angle)));
  return { az: wrap360(r.az + snap.off), el: r.el };
}

/* ---------- HUD loop ---------- */
function hud() {
  const p = pose();
  if (p) {
    const g = { W: 1, H: 1, vw: 0, vh: 0, s: 1 };
    const r = aim({ ...p, angle: screenAngle(), g }, 0, 0);
    $('hdg').innerHTML = Math.round(r.az) + '°<small>' + card(r.az) + '</small>';
    $('pitch').textContent = (r.el >= 0 ? 'Tilt +' : 'Tilt ') + r.el.toFixed(1) + '°' + (Math.abs(r.el) > 25 ? ' · hold the phone more upright' : '');
  }
  const gc = $('cGps');
  if (S.lat == null) { gc.textContent = 'GPS waiting'; gc.className = 'chip bad'; }
  else { gc.textContent = S.manualPos ? 'Position set by hand' : 'GPS ±' + fmtD(S.acc || 0); gc.className = 'chip ' + (S.acc > 30 && !S.manualPos ? 'bad' : 'ok'); }
  const cc = $('cCmp');
  if (cfg.manual) { cc.textContent = 'Manual heading'; cc.className = 'chip'; }
  else if (!S.R) { cc.textContent = 'No compass yet'; cc.className = 'chip bad'; }
  else if (S.compassAcc != null && (S.compassAcc < 0 || S.compassAcc > 15)) { cc.textContent = 'Compass ±' + (S.compassAcc < 0 ? '?' : Math.round(S.compassAcc)) + '° · wave in a figure 8'; cc.className = 'chip bad'; }
  else { cc.textContent = 'Compass' + (S.compassAcc != null ? ' ±' + Math.round(S.compassAcc) + '°' : ' on'); cc.className = 'chip ok'; }
  const hc = $('cHgt');
  if (S.lat != null) { const e = eyeInfo(); hc.hidden = false; hc.textContent = e.src === 'estimate' ? 'Height: working it out…' : e.src === 'building' ? 'Up to ' + fmtH(e.B) + ' up (building), refining…' : fmtH(e.h) + ' up · auto ±' + fmtH(e.acc); hc.className = 'chip ok'; }
  const k = $('cCal');
  k.hidden = !cfg.calAt; if (cfg.calAt) { k.textContent = 'Calibrated ' + (cfg.cal >= 0 ? '+' : '') + cfg.cal.toFixed(1) + '°'; k.className = 'chip ok'; }
  requestAnimationFrame(hud);
}

/* ---------- map ---------- */
let map, layers = {}, overlay;
function ensureMap() {
  if (map || !window.L) return;
  const base = {
    Topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenStreetMap, SRTM | © OpenTopoMap' }),
    Satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri' }),
    Streets: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' })
  };
  map = L.map('map', { zoomControl: false, layers: [base.Topo] }).setView(S.lat != null ? [S.lat, S.lon] : [39.5, -98.35], S.lat != null ? 12 : 4);
  L.control.layers(base, null, { position: 'topright' }).addTo(map);
  L.control.scale({ imperial: imp(), metric: !imp() }).addTo(map);
  overlay = L.layerGroup().addTo(map);
  map.on('click', onMapClick);
}
function openSheet(title) {
  $('shTitle').textContent = title || 'Map';
  $('sheet').classList.add('open'); ensureMap();
  setTimeout(() => map && map.invalidateSize(), 300);
  $('manRow').hidden = !cfg.manual && S.lat != null;
}
function closeSheet() { $('sheet').classList.remove('open'); pick = null; $('pickbanner').classList.remove('on'); }

/* ---------- locate ---------- */
let last = null;          // {az, el, lat, lon}
async function locate(az, el) {
  if (S.lat == null) { openSheet('Where are you?'); setPick('pos', 'No GPS fix yet. Tap your own position on the map.'); return; }
  last = { az, el, lat: S.lat, lon: S.lon };
  openSheet('Finding the spot…');
  $('rmain').textContent = 'Tracing your line of sight…'; $('rsub').textContent = card(az) + ' ' + az.toFixed(1) + '°, tilt ' + el.toFixed(2) + '°';
  const E = eyeInfo();
  const q = { lat: S.lat, lon: S.lon, eyeH: E.h, hAcc: E.acc || 0, az, maxD: Math.max(1, +cfg.maxKm || 150) * 1000 };
  let r, lo, hi;
  try {
    r = await castRay(T, { ...q, el });
    // near end: tilt 0.2° lower and you 1 sigma lower; far end: the opposite
    [lo, hi] = await Promise.all([castRay(T, { ...q, el: el - 0.2, eyeH: Math.max(1.6, q.eyeH - q.hAcc) }), castRay(T, { ...q, el: el + 0.2, eyeH: q.eyeH + q.hAcc })]);
  } catch (e) { $('rmain').textContent = 'Could not load terrain'; $('rsub').textContent = 'Check your connection and try again.'; return; }
  if (last.az !== az || last.el !== el) return;       // superseded by a newer request
  showResult(q, el, r, lo, hi);
}
function showResult(q, el, r, lo, hi) {
  ensureMap();
  if (!map) { const z = { addTo: () => z, bindTooltip: () => z }; window.L = window.L || { polygon: () => z, polyline: () => z, circleMarker: () => z, latLngBounds: () => ({ pad: () => 0 }) }; map = { fitBounds() {}, invalidateSize() {}, setView() {} }; overlay = { clearLayers() {} }; toast('Map could not load; showing the result as text.'); }
  overlay.clearLayers(); let fit;
  const me = [q.lat, q.lon];
  const endD = r.hit ? r.hit.d : q.maxD;
  // ±1.5° wedge: how much heading error moves the answer sideways
  const w = 1.5, wd = Math.min(q.maxD, endD * 1.15);
  L.polygon([me, destPoint(q.lat, q.lon, q.az - w, wd), destPoint(q.lat, q.lon, q.az, wd), destPoint(q.lat, q.lon, q.az + w, wd)],
    { stroke: false, fillColor: '#ff4d2e', fillOpacity: 0.12, interactive: false }).addTo(overlay);
  L.polyline([me, destPoint(q.lat, q.lon, q.az, wd)], { color: '#ff4d2e', weight: 2, dashArray: '6 6', interactive: false }).addTo(overlay);
  if (r.hit && lo.hit) {   // stretch of the line the spot could be on if tilt is off by 0.2°
    const far = hi.hit ? hi.hit.d : q.maxD;
    L.polyline([destPoint(q.lat, q.lon, q.az, lo.hit.d), destPoint(q.lat, q.lon, q.az, Math.min(far, wd))], { color: '#ff4d2e', weight: 6, opacity: .55, interactive: false }).addTo(overlay);
  }
  L.circleMarker(me, { radius: 7, color: '#fff', weight: 2, fillColor: '#3d8bff', fillOpacity: 1 }).addTo(overlay).bindTooltip('You');
  if (r.hit) {
    L.circleMarker([r.hit.lat, r.hit.lon], { radius: 10, color: '#fff', weight: 3, fillColor: '#ff4d2e', fillOpacity: 1 }).addTo(overlay);
    fit = [L.latLngBounds([me, [r.hit.lat, r.hit.lon]]).pad(0.2), { maxZoom: 15 }];
    $('shTitle').textContent = 'Your spot';
    $('rmain').textContent = fmtD(r.hit.d) + ' away, ' + card(q.az) + ' ' + Math.round(q.az) + '°';
    const near = lo.hit ? lo.hit.d : null, farD = hi.hit ? hi.hit.d : null;
    let sub = 'Ground there: ' + fmtH(r.hit.ground) + ' · ' + r.hit.lat.toFixed(5) + ', ' + r.hit.lon.toFixed(5);
    sub += '\nFrom ' + fmtH(q.eyeH) + ' up.';
    if (near != null) sub += ' Allowing for small tilt' + (q.hAcc ? ' and height' : '') + ' errors it could be ' + fmtD(near) + ' to ' + (farD != null ? fmtD(farD) : 'beyond ' + fmtD(q.maxD)) + ' (thick red stretch).';
    $('rsub').textContent = sub; $('rsub').style.whiteSpace = 'pre-line';
    const ll = r.hit.lat.toFixed(6) + ',' + r.hit.lon.toFixed(6);
    $('aApple').href = 'https://maps.apple.com/?ll=' + ll + '&q=Spot&z=14&t=k';
    $('aGoogle').href = 'https://www.google.com/maps/search/?api=1&query=' + ll;
    $('rmore').hidden = false;
  } else {
    fit = [L.latLngBounds([me, destPoint(q.lat, q.lon, q.az, wd)]).pad(0.15)];
    $('shTitle').textContent = 'No ground hit';
    $('rmain').textContent = el > 0.5 ? 'That looks like sky' : 'Nothing within ' + fmtD(q.maxD);
    $('rsub').textContent = 'Your line of sight did not meet the ground. Aim a little lower, raise the range in Settings, or nudge it below.';
    $('rmore').hidden = false; $('aApple').removeAttribute('href'); $('aGoogle').removeAttribute('href');
  }
  drawProfile(q, el, r);
  requestAnimationFrame(() => { map.invalidateSize(); map.fitBounds(...fit); });
}
function drawProfile(q, el, r) {
  const c = $('prof'), dpr = devicePixelRatio || 1, Wd = c.clientWidth, Hd = c.clientHeight;
  c.width = Wd * dpr; c.height = Hd * dpr;
  const x = c.getContext('2d'); x.scale(dpr, dpr); x.clearRect(0, 0, Wd, Hd);
  const P = r.profile; if (!P.length) return;
  const maxD = r.hit ? Math.min(q.maxD, r.hit.d * 1.25) : P[P.length - 1].d;
  const pts = P.filter(p => p.d <= maxD);
  const ray = d => r.h0 + d * Math.tan(el * D2R) - drop(d);
  let lo = Math.min(r.h0, ...pts.map(p => p.g)), hi = Math.max(r.h0, ...pts.map(p => p.g));
  hi = Math.max(hi, Math.min(ray(r.hit ? r.hit.d : maxD), hi + (hi - lo))); const pad = (hi - lo) * 0.12 + 5; lo -= pad; hi += pad;
  const X = d => d / maxD * Wd, Y = h => Hd - (h - lo) / (hi - lo) * Hd;
  x.beginPath(); x.moveTo(0, Hd); pts.forEach(p => x.lineTo(X(p.d), Y(p.g))); x.lineTo(X(pts[pts.length - 1].d), Hd); x.closePath();
  x.fillStyle = '#26303c'; x.fill();
  x.lineWidth = 2; x.strokeStyle = '#c9d3dd';
  for (let i = 1; i < pts.length; i++) if (pts[i].visible) { x.beginPath(); x.moveTo(X(pts[i - 1].d), Y(pts[i - 1].g)); x.lineTo(X(pts[i].d), Y(pts[i].g)); x.stroke(); }
  x.strokeStyle = '#ff4d2e'; x.setLineDash([5, 4]); x.beginPath(); x.moveTo(0, Y(r.h0));
  const end = r.hit ? r.hit.d : maxD; for (let d = 0; d <= end; d += end / 60) x.lineTo(X(d), Y(ray(d))); x.stroke(); x.setLineDash([]);
  x.fillStyle = '#3d8bff'; x.beginPath(); x.arc(3, Y(r.h0), 4, 0, 7); x.fill();
  if (r.hit) { x.fillStyle = '#ff4d2e'; x.beginPath(); x.arc(X(r.hit.d), Y(r.hit.ground - drop(r.hit.d)), 5, 0, 7); x.fill(); }
  x.fillStyle = '#9aa6b2'; x.font = '12px Inter,sans-serif'; x.fillText(fmtD(maxD), Wd - x.measureText(fmtD(maxD)).width - 6, Hd - 6);
}

/* ---------- map picking: calibration landmark / manual position ---------- */
let pick = null, calReading = null;
function setPick(kind, msg) { pick = kind; $('pickbanner').textContent = msg; $('pickbanner').classList.add('on'); }
function onMapClick(e) {
  const { lat, lng } = e.latlng;
  if (pick === 'pos') {
    S.lat = lat; S.lon = lng; S.acc = 0; S.manualPos = true; updDecl();
    pick = null; $('pickbanner').classList.remove('on'); overlay.clearLayers();
    L.circleMarker([lat, lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#3d8bff', fillOpacity: 1 }).addTo(overlay);
    toast('Position set. Now aim and press the red button.'); closeSheet();
  } else if (pick === 'cal' && calReading) {
    const want = bearingTo(calReading.lat, calReading.lon, lat, lng);
    const delta = wrap180(want - calReading.az);
    cfg.cal = wrap180((cfg.cal || 0) + delta); cfg.calAt = Date.now();
    // height: the sight line hit the ground at the spot you tapped
    const d = distance(calReading.lat, calReading.lon, lat, lng), gL = Math.max(0, T.elev(lat, lng)), g0 = Math.max(0, T.elev(calReading.lat, calReading.lon));
    let hMsg = '';
    if (calReading.el < -0.4 && isFinite(gL) && isFinite(g0) && d > 30) {
      const h = gL - d * Math.tan(calReading.el * D2R) + drop(d) - g0;
      // uncertainty from 0.2° of tilt error and ~1% of the distance
      const acc = Math.abs(d * (Math.tan((calReading.el - 0.2) * D2R) - Math.tan(calReading.el * D2R))) + 3;
      if (h > 0 && h < 2000) { cfg.hCal = { h, acc, lat: calReading.lat, lon: calReading.lon, at: Date.now() }; hMsg = ' Your height is measured: ' + fmtH(h) + ' above the ground (±' + fmtH(acc) + ').'; }
    }
    save();
    pick = null; $('pickbanner').classList.remove('on'); calReading = null;
    overlay.clearLayers();
    L.polyline([[S.lat, S.lon], [lat, lng]], { color: '#3d8bff', weight: 2 }).addTo(overlay);
    L.circleMarker([lat, lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#3d8bff', fillOpacity: 1 }).addTo(overlay);
    $('rmain').textContent = 'Calibrated'; $('rsub').textContent = 'Your compass read ' + Math.abs(delta).toFixed(1) + '° ' + (delta > 0 ? 'left' : 'right') + ' of the landmark. That is now corrected (total ' + (cfg.cal >= 0 ? '+' : '') + cfg.cal.toFixed(1) + '°).' + hMsg;
    $('rmore').hidden = true;
  }
}

/* ---------- position ---------- */
function updDecl() {
  const now = new Date(), y = now.getFullYear() + (now - new Date(now.getFullYear(), 0, 1)) / 31557600000;
  S.decl = declination(S.lat, S.lon, 0, y);
  $('sDecLbl').textContent = 'Magnetic declination, ° east (automatic here: ' + S.decl.toFixed(1) + '°). Leave empty unless you know better.';
}
function startGps() {
  if (!navigator.geolocation) return;
  navigator.geolocation.watchPosition(p => {
    if (S.manualPos) return;
    const first = S.lat == null;
    if (S.lat != null && distance(S.lat, S.lon, p.coords.latitude, p.coords.longitude) > 50) alts.length = 0;   // moved: start over
    S.lat = p.coords.latitude; S.lon = p.coords.longitude; S.acc = p.coords.accuracy;
    // iPhone reports altitude above sea level, which matches the terrain data
    const al = p.coords.altitude, aa = p.coords.altitudeAccuracy;
    if (iOS && al != null && aa != null && aa > 0 && aa <= 80) { alts.push({ alt: al, acc: aa }); if (alts.length > 40) alts.shift(); }
    if (first) { updDecl(); T.preload([[S.lat, S.lon]]); }
    lookBuilding(S.lat, S.lon);
  }, e => toast('Location: ' + e.message + '. You can set your position on the map.'), { enableHighAccuracy: true, maximumAge: 5000 });
}

/* ---------- start ---------- */
async function start() {
  try {
    if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') toast('Motion access was not allowed. On iPhone: close the tab, reopen the page and tap Allow.', 6000);
    }
  } catch (e) {}
  startGps();
  try {
    const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    video.srcObject = st; await video.play().catch(() => {});
  } catch (e) { toast('No camera (' + (e.name || 'blocked') + '). You can still aim with the crosshair.', 5000); }
  $('start').classList.add('gone');
  requestAnimationFrame(hud);
  setTimeout(() => { if (!S.R && !cfg.manual) { cfg.manual = true; save(); applyCfg(); toast('No motion sensors found, so manual mode is on.', 5000); } }, 2500);
}
$('startbtn').onclick = start;
if (!window.isSecureContext) $('warn').textContent = 'This page must be opened over https:// for the camera, GPS and compass to work.';

/* ---------- controls ---------- */
const hint = $('hint');
$('go').onclick = () => {
  const snap = frozenSnap || snapshot();
  if (!snap) return toast('Waiting for the compass…');
  const r = aim(snap, snap.g.vw / 2, snap.g.vh / 2);
  locate(r.az, r.el);
};
cam.addEventListener('click', e => {
  if (e.target.closest('#bar,#manual')) return;
  const snap = frozenSnap || snapshot(); if (!snap) return toast('Waiting for the compass…');
  const rect = cam.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
  const m = $('tapmark'); m.style.left = x + 'px'; m.style.top = y + 'px'; m.style.display = 'block';
  const r = aim(snap, x, y); locate(r.az, r.el);
});
$('bFreeze').onclick = e => {
  e.stopPropagation();
  if (frozenSnap) { frozenSnap = null; cam.classList.remove('frozen'); $('bFreeze').classList.remove('on'); $('bFreeze').lastChild.textContent = 'Freeze'; $('tapmark').style.display = 'none'; hint.textContent = 'Aim at a spot, then press the red button'; return; }
  const snap = snapshot(); if (!snap) return toast('Waiting for the compass…');
  frozenSnap = snap;
  const g = snap.g; frozen.width = g.W; frozen.height = g.H;
  try { frozen.getContext('2d').drawImage(video, 0, 0, g.W, g.H); } catch (er) {}
  cam.classList.add('frozen'); $('bFreeze').classList.add('on'); $('bFreeze').lastChild.textContent = 'Live';
  hint.textContent = 'Frozen. Tap the exact spot you mean';
};
$('bMap').onclick = e => { e.stopPropagation(); openSheet(last ? 'Your spot' : 'Map'); if (!last && S.lat != null && map) map.setView([S.lat, S.lon], 13); };
$('shClose').onclick = closeSheet;
$('bSet').onclick = e => { e.stopPropagation(); $('pSet').classList.add('open'); };
$('cHgt').onclick = e => e.stopPropagation();
$('bCal').onclick = e => { e.stopPropagation(); $('pCal').classList.add('open'); };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('.panel').classList.remove('open'));
document.querySelectorAll('.panel').forEach(p => p.addEventListener('click', e => { if (e.target === p) p.classList.remove('open'); }));
$('bTake').onclick = () => {
  if (S.lat == null) return toast('Need your position first (GPS or set it on the map).');
  const snap = snapshot(); if (!snap) return toast('Waiting for the compass…');
  const r = aim(snap, snap.g.vw / 2, snap.g.vh / 2);
  calReading = { az: r.az, el: r.el, lat: S.lat, lon: S.lon };
  $('pCal').classList.remove('open');
  openSheet('Calibrate'); setPick('cal', 'Now tap the landmark on the map');
  $('rmain').textContent = 'Reading taken: ' + r.az.toFixed(1) + '°'; $('rsub').textContent = 'Zoom in and tap exactly where the landmark is.'; $('rmore').hidden = true;
  setTimeout(() => map && map.setView([S.lat, S.lon], 12), 320);
};
$('bResetCal').onclick = () => { cfg.cal = 0; cfg.calAt = 0; save(); toast('Calibration cleared'); };
$('bSetPos').onclick = () => setPick('pos', 'Tap your own position on the map');
$('bCopy').onclick = async () => {
  const t = $('rsub').textContent.match(/-?\d+\.\d{5}, -?\d+\.\d{5}/);
  try { await navigator.clipboard.writeText(t ? t[0] : ''); toast('Coordinates copied'); } catch (e) { toast(t ? t[0] : 'Could not copy'); }
};
document.querySelectorAll('[data-n]').forEach(b => b.onclick = () => {
  if (!last) return; const [k, v] = b.dataset.n.split(':');
  const az = k === 'az' ? wrap360(last.az + +v) : last.az, el = k === 'el' ? last.el + +v : last.el;
  locate(az, el);
});
['mHdg', 'mPit'].forEach(id => $(id).oninput = () => { $('mHdgV').textContent = (+$('mHdg').value).toFixed(1) + '°'; $('mPitV').textContent = (+$('mPit').value).toFixed(2) + '°'; });

/* ---------- settings ---------- */
const fields = { sMax: 'maxKm', sFov: 'fov', sUnits: 'units', sDec: 'dec' };
const eyeShow = () => { $('sEye').value = cfg.eyeOv === '' ? '' : (imp() ? Math.round(cfg.eyeOv * 3.281 * 10) / 10 : cfg.eyeOv); $('sEye').placeholder = 'Automatic from GPS'; $('sEye').previousElementSibling.textContent = 'Height above the ground is worked out automatically from GPS altitude. Only type a number (' + (imp() ? 'feet' : 'metres') + ') if it looks wrong; clear it to go back to automatic.'; };
$('sEye').addEventListener('change', () => { const s = $('sEye').value.trim(), v = +s; cfg.eyeOv = s === '' || !isFinite(v) ? '' : (imp() ? v / 3.281 : v); save(); });
function applyCfg() {
  for (const [id, k] of Object.entries(fields)) $(id).value = cfg[k];
  eyeShow();
  $('sLock').checked = !!cfg.lock; $('sMan').checked = !!cfg.manual;
  document.body.classList.toggle('manual', !!cfg.manual);
}
for (const [id, k] of Object.entries(fields)) $(id).addEventListener('change', () => { cfg[k] = $(id).value; save(); if (id === 'sUnits') eyeShow(); });
$('sLock').onchange = () => { cfg.lock = $('sLock').checked; save(); };
$('sMan').onchange = () => { cfg.manual = $('sMan').checked; save(); applyCfg(); $('manRow').hidden = false; };
applyCfg();
}
