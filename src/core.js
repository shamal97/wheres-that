//#CORE
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const R_E = 6371008.8;      // mean earth radius, m
const K_REF = 0.13;         // standard atmospheric refraction coefficient
const wrap360 = a => ((a % 360) + 360) % 360;
const wrap180 = a => { a = wrap360(a); return a > 180 ? a - 360 : a; };

/* ---------- device orientation ---------- */
// W3C DeviceOrientation: R = Rz(alpha) * Rx(beta) * Ry(gamma); maps device frame
// (x right, y top, z out of screen) to earth frame (x east, y north, z up).
function rotMat(al, be, ga) {
  const a = al * D2R, b = be * D2R, g = ga * D2R;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  return [
    [ca * cg - sa * sb * sg, -sa * cb, ca * sg + sa * sb * cg],
    [sa * cg + ca * sb * sg, ca * cb, sa * sg - ca * sb * cg],
    [-cb * sg, sb, cb * cg]
  ];
}
const mulMV = (M, v) => [0, 1, 2].map(i => M[i][0] * v[0] + M[i][1] * v[1] + M[i][2] * v[2]);
// azimuth clockwise from the frame's north, elevation above horizontal, degrees
function azEl(e) {
  return { az: wrap360(Math.atan2(e[0], e[1]) * R2D), el: Math.atan2(e[2], Math.hypot(e[0], e[1])) * R2D };
}
// a point on screen relative to its centre (right = a, up = b, in camera pixels) with focal length f,
// screen rotated by `angle` degrees (screen.orientation.angle) -> ray in the device frame
function screenRay(a, b, f, angle) {
  const t = (angle || 0) * D2R, c = Math.cos(t), s = Math.sin(t);
  return [a * c + b * s, -a * s + b * c, -f];
}

/* ---------- geodesy ---------- */
function destPoint(lat, lon, brg, d) {
  const p1 = lat * D2R, l1 = lon * D2R, t = brg * D2R, dr = d / R_E;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(dr) + Math.cos(p1) * Math.sin(dr) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(dr) * Math.cos(p1), Math.cos(dr) - Math.sin(p1) * Math.sin(p2));
  return [p2 * R2D, ((l2 * R2D + 540) % 360) - 180];
}
function distance(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R, p2 = lat2 * D2R, dp = p2 - p1, dl = (lon2 - lon1) * D2R;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R_E * Math.asin(Math.min(1, Math.sqrt(h)));
}
function bearingTo(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
  return wrap360(Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * R2D);
}
// how far the earth's surface drops below a level line at distance d (with refraction)
const drop = d => d * d * (1 - K_REF) / (2 * R_E);

/* ---------- terrain (Terrarium elevation tiles, ~30 m at zoom 12) ---------- */
const TILE_Z = 12;
const tileUrl = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
function makeTerrain(loadTile) {           // loadTile(url) -> Promise<Uint8ClampedArray RGBA 256x256>
  const cache = new Map();
  const n = 2 ** TILE_Z;
  const px = (lat, lon) => {
    const s = Math.sin(lat * D2R);
    return [(lon + 180) / 360 * n * 256, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n * 256];
  };
  const key = (x, y) => x + '/' + y;
  function ensure(x, y) {
    x = ((x % n) + n) % n;
    const k = key(x, y);
    if (!cache.has(k)) {
      const entry = { data: null };
      entry.p = loadTile(tileUrl(TILE_Z, x, y)).then(d => { entry.data = d; }, () => { entry.data = 'err'; });
      cache.set(k, entry);
    }
    return cache.get(k);
  }
  function raw(X, Y) {
    const tx = Math.floor(X / 256), ty = Math.floor(Y / 256);
    const e = cache.get(key(((tx % n) + n) % n, ty));
    if (!e || !e.data || e.data === 'err') return NaN;
    const i = ((Y - ty * 256) * 256 + (X - tx * 256)) * 4, d = e.data;
    return d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768;
  }
  function elev(lat, lon) {             // bilinear, synchronous; NaN if tile missing
    const [x, y] = px(lat, lon);
    const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5), fx = x - 0.5 - x0, fy = y - 0.5 - y0;
    const a = raw(x0, y0), b = raw(x0 + 1, y0), c = raw(x0, y0 + 1), d = raw(x0 + 1, y0 + 1);
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }
  async function preload(points) {
    const ps = [];
    for (const [lat, lon] of points) {
      const [x, y] = px(lat, lon);
      const tx = Math.floor(x / 256), ty = Math.floor(y / 256);
      for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
        // neighbours only when close to a tile edge
        const ex = x - tx * 256, ey = y - ty * 256;
        if ((dx === -1 && ex > 2) || (dx === 1 && ex < 254) || (dy === -1 && ey > 2) || (dy === 1 && ey < 254)) continue;
        ps.push(ensure(tx + dx, ty + dy).p);
      }
    }
    await Promise.all(ps);
  }
  return { elev, preload };
}

/* ---------- line of sight ---------- */
// Walk a ray from the observer outwards until it meets the ground.
async function castRay(T, o) {
  const { lat, lon, eyeH, az, el, maxD } = o;
  const step = d => Math.max(12, Math.min(120, d / 250));
  const dists = [];
  for (let d = 20; d <= maxD; d += step(d)) dists.push(d);
  const pts = dists.map(d => destPoint(lat, lon, az, d));
  await T.preload([[lat, lon], ...pts.filter((_, i) => i % 4 === 0), pts[pts.length - 1]]);
  const g0 = T.elev(lat, lon);
  const h0 = (isFinite(g0) ? g0 : 0) + eyeH;
  const tanEl = Math.tan(el * D2R);
  const rayH = d => h0 + d * tanEl - drop(d);
  const profile = [];
  let prevD = 0, hit = null, maxAngle = -90, gaps = 0;
  for (let i = 0; i < dists.length; i++) {
    const d = dists[i], [la, lo] = pts[i];
    let g = T.elev(la, lo);
    if (!isFinite(g)) { gaps++; prevD = d; continue; }
    g = Math.max(g, 0);                                         // sea surface, not sea floor
    const visAngle = Math.atan2(g - drop(d) - h0, d) * R2D;    // angle up to this bit of ground
    const visible = visAngle > maxAngle;
    if (visible) maxAngle = visAngle;
    profile.push({ d, g: g - drop(d), visible });
    if (rayH(d) <= g) {
      let a = prevD, b = d;                       // refine the crossing
      for (let k = 0; k < 12; k++) {
        const m = (a + b) / 2, [ml, mo] = destPoint(lat, lon, az, m), mg = Math.max(0, T.elev(ml, mo));
        if (isFinite(mg) && rayH(m) <= mg) b = m; else a = m;
      }
      const [hl, ho] = destPoint(lat, lon, az, b);
      hit = { lat: hl, lon: ho, d: b, ground: T.elev(hl, ho) };
      break;
    }
    prevD = d;
  }
  return { hit, h0, ground0: g0, profile, gaps, horizonAngle: maxAngle };
}

/* ---------- magnetic declination (World Magnetic Model 2025, valid 2025-2030) ---------- */
const WMM = {epoch:2025,g:[0,-29351.8,-1410.8,-2556.6,2951.1,1649.3,1361,-2404.1,1243.8,453.6,895,799.5,55.7,-281.1,12.1,-233.2,368.9,187.2,-138.7,-142,20.9,64.4,63.8,76.9,-115.7,-40.9,14.9,-60.7,79.5,-77,-8.8,59.3,15.8,2.5,-11.1,14.2,23.2,10.8,-17.5,2,-21.7,16.9,15,-16.8,0.9,4.6,7.8,3,-0.2,-2.5,-13.1,2.4,8.6,-8.7,-12.9,-1.3,-6.4,0.2,2,-1,-0.6,-0.9,1.5,0.9,-2.7,-3.9,2.9,-1.5,-2.5,2.4,-0.6,-0.1,-0.6,-0.1,1.1,-1,-0.2,2.6,-2,-0.2,0.3,1.2,-1.3,0.6,0.6,0.5,-0.1,-0.4,-0.2,-1.3,-0.7],h:[0,0,4545.4,0,-3133.6,-815.1,0,-56.6,237.5,-549.5,0,278.6,-133.9,212,-375.6,0,45.4,220.2,-122.9,43,106.1,0,-18.4,16.8,48.8,-59.8,10.9,72.7,0,-48.9,-14.4,-1,23.4,-7.4,-25.1,-2.3,0,7.1,-12.6,11.4,-9.7,12.7,0.7,-5.2,3.9,0,-24.8,12.2,8.3,-3.3,-5.2,7.2,-0.6,0.8,10,0,3.3,0,2.4,5.3,-9.1,0.4,-4.2,-3.8,0.9,-9.1,0,0,2.9,-0.6,0.2,0.5,-0.3,-1.2,-1.7,-2.9,-1.8,-2.3,0,-1.3,0.7,1,-1.4,0,0.6,-0.1,0.8,0.1,-1,0.1,0.2],gd:[0,12,9.7,-11.6,-5.2,-8,-1.3,-4.2,0.4,-15.6,-1.6,-2.4,-6,5.6,-7,0.6,1.4,0,0.6,2.2,0.9,-0.2,-0.4,0.9,1.2,-0.9,0.3,0.9,0,-0.1,-0.1,0.5,-0.1,-0.8,-0.8,0.8,-0.1,0.2,0,0.5,-0.1,0.3,0.2,0,0.2,0,-0.1,0.1,0.3,-0.3,0,0.3,-0.1,0.1,-0.1,0.1,0,0.1,0.1,0,-0.3,0,-0.1,-0.1,0,0,0,0,0,0,0,-0.1,0,0,-0.1,-0.1,-0.1,-0.1,0,0,0,0,0,0,0.1,0,0,0,-0.1,0,-0.1],hd:[0,0,-21.5,0,-27.7,-12.1,0,4,-0.3,-4.1,0,-1.1,4.1,1.6,-4.4,0,-0.5,2.2,0.4,1.7,1.9,0,0.3,-1.6,-0.4,0.9,0.7,0.9,0,0.6,0.5,-0.8,0,-1,0.6,-0.2,0,-0.2,0.5,-0.4,0.4,-0.5,-0.6,0.3,0.2,0,-0.3,0.3,-0.3,0.3,0.2,-0.1,-0.2,0.4,0.1,0,0,0,-0.2,0.1,-0.1,0.1,0,-0.1,0.2,0,0,0,0.1,0,0.1,0,0,0.1,0,0,0,0,0,0,0,-0.1,0.1,0,0,0,0,0,0,0,-0.1]};
function declination(latDeg, lonDeg, altKm, year) {
  const N = 12, a = 6371.2, A = 6378.137, f = 1 / 298.257223563, e2 = f * (2 - f);
  const lat = latDeg * D2R, lon = lonDeg * D2R;
  const Rc = A / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  const p = (Rc + altKm) * Math.cos(lat), z = (Rc * (1 - e2) + altKm) * Math.sin(lat);
  const r = Math.hypot(p, z), latc = Math.asin(z / r);
  const ct = Math.sin(latc), st = Math.cos(latc);        // cos/sin of geocentric colatitude
  const dt = year - WMM.epoch;
  const P = [], dP = [], S = [];
  for (let n = 0; n <= N; n++) { P.push([]); dP.push([]); S.push([]); }
  P[0][0] = 1; dP[0][0] = 0; S[0][0] = 1;
  for (let n = 1; n <= N; n++) {
    S[n][0] = S[n - 1][0] * (2 * n - 1) / n;
    for (let m = 1; m <= n; m++) S[n][m] = S[n][m - 1] * Math.sqrt((n - m + 1) * (m === 1 ? 2 : 1) / (n + m));
    for (let m = 0; m <= n; m++) {
      if (n === m) {
        P[n][m] = st * P[n - 1][m - 1]; dP[n][m] = st * dP[n - 1][m - 1] + ct * P[n - 1][m - 1];
      } else {
        const K = n > 1 ? ((n - 1) ** 2 - m * m) / ((2 * n - 1) * (2 * n - 3)) : 0;
        const p2 = m <= n - 2 ? P[n - 2][m] : 0, d2 = m <= n - 2 ? dP[n - 2][m] : 0;
        P[n][m] = ct * P[n - 1][m] - K * p2;
        dP[n][m] = ct * dP[n - 1][m] - st * P[n - 1][m] - K * d2;
      }
    }
  }
  let X = 0, Y = 0, Z = 0;
  for (let n = 1; n <= N; n++) {
    const ar = (a / r) ** (n + 2);
    for (let m = 0; m <= n; m++) {
      const i = n * (n + 1) / 2 + m;
      const g = (WMM.g[i] + dt * WMM.gd[i]) * S[n][m], h = (WMM.h[i] + dt * WMM.hd[i]) * S[n][m];
      const cm = Math.cos(m * lon), sm = Math.sin(m * lon);
      X += ar * (g * cm + h * sm) * dP[n][m];
      if (st > 1e-9) Y += ar * m * (g * sm - h * cm) * P[n][m] / st;
      Z -= (n + 1) * ar * (g * cm + h * sm) * P[n][m];
    }
  }
  const psi = latc - lat;                                 // rotate to geodetic frame
  const Xg = X * Math.cos(psi) - Z * Math.sin(psi);
  return Math.atan2(Y, Xg) * R2D;
}
//#ENDCORE
