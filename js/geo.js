// Petites fonctions géographiques partagées (navigateur, worker et Node).

export const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Projection équirectangulaire locale (mètres) autour d'un point de référence. */
export function makeProjection(lat0, lon0) {
  const kx = Math.cos(lat0 * RAD) * EARTH_R * RAD;
  const ky = EARTH_R * RAD;
  return {
    toXY: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    toLatLon: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

/** Boîte englobante (sud, ouest, nord, est) d'un cercle de rayon r mètres. */
export function bboxAround(lat, lon, r) {
  const dLat = r / (EARTH_R * RAD);
  const dLon = r / (EARTH_R * RAD * Math.cos(lat * RAD));
  return { s: lat - dLat, w: lon - dLon, n: lat + dLat, e: lon + dLon };
}

// --- Repère local de la carte ----------------------------------------------------------
// Coordonnées en mètres autour d'un centre, dans le plan Web Mercator (x vers l'est, y vers le
// sud) : linéaires par rapport à la carte et aux tuiles, donc directement utilisables sur le GPU.

export const WORLD_M = 2 * Math.PI * 6378137; // largeur du monde en Web Mercator (m à l'équateur)

export function localFrame([lat0, lon0]) {
  const scale = Math.cos(lat0 * RAD);
  const mx = (lon) => (lon + 180) / 360;
  const my = (lat) => { const s = Math.sin(lat * RAD); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  const x0 = mx(lon0), y0 = my(lat0), k = WORLD_M * scale;
  return {
    lat0, lon0, scale, x0, y0, k,
    x: (lon) => (mx(lon) - x0) * k,
    y: (lat) => (my(lat) - y0) * k,
  };
}

// --- Tuiles Web Mercator -------------------------------------------------

export function lonToTileX(lon, z) {
  return ((lon + 180) / 360) * 2 ** z;
}

export function latToTileY(lat, z) {
  const r = lat * RAD;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
}

/** Pseudo-aléatoire reproductible (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
