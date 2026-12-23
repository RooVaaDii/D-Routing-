// Altitudes. Tourne dans js/worker.js (et dans Node pour les tests).
// - Terrarium : tuiles mondiales libres (Mapzen / AWS Open Data : SRTM, EU-DEM…) ;
// - IGN RGE ALTI en France : modèle du sol nu, bien plus fiable en ville, chargé par petites
//   dalles sur une grille fixe (chacune est mise en cache par le service worker).

import { lonToTileX, latToTileY } from './geo.js';
import { fetchRetry } from './ofmnet.js';

const TILE = 256;
const TERRARIUM_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

/** Exécute fn sur chaque élément, `n` à la fois. */
async function pool(items, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// --- Terrarium --------------------------------------------------------------------------

/** Choisit le zoom le plus fin possible sans dépasser maxTiles tuiles. */
export function planTiles(bbox, maxTiles) {
  for (let z = 14; z >= 9; z--) {
    const x0 = Math.floor(lonToTileX(bbox.w, z)), x1 = Math.floor(lonToTileX(bbox.e, z));
    const y0 = Math.floor(latToTileY(bbox.n, z)), y1 = Math.floor(latToTileY(bbox.s, z));
    const nx = x1 - x0 + 1, ny = y1 - y0 + 1;
    if (nx * ny <= maxTiles || z === 9) return { z, x0, y0, nx, ny };
  }
}

/** Mosaïque des tuiles Terrarium couvrant la bbox, lissée. */
export async function loadTerrarium(bbox, { maxTiles = 64, onProgress, signal } = {}) {
  const plan = planTiles(bbox, maxTiles);
  const { z, x0, y0, nx, ny } = plan;
  const W = nx * TILE, H = ny * TILE;
  const data = new Float32Array(W * H);
  const jobs = [];
  for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) jobs.push([tx, ty]);
  let done = 0;
  await pool(jobs, 8, async ([tx, ty]) => {
    const buf = await fetchRetry(TERRARIUM_URL(z, x0 + tx, y0 + ty), { signal });
    if (buf) {
      const { width, channels, px } = await decodePng(buf);
      for (let r = 0; r < TILE; r++) {
        let p = r * width * channels, o = (ty * TILE + r) * W + tx * TILE;
        for (let c = 0; c < TILE; c++, p += channels) data[o++] = px[p] * 256 + px[p + 1] + px[p + 2] / 256 - 32768;
      }
    }
    onProgress?.(++done / jobs.length);
  });
  return { ...plan, W, H, data: boxBlur(data, W, H, z >= 14 ? 3 : 2) };
}

/**
 * Décodeur PNG minimal (8 bits, RVB ou RVBA, non entrelacé : le format des tuiles Terrarium).
 * On évite le canvas : certains navigateurs y ajoutent du bruit contre le pistage, ce qui
 * fausserait les altitudes de plusieurs centaines de mètres.
 */
export async function decodePng(buf) {
  const dv = new DataView(buf), bytes = new Uint8Array(buf);
  if (dv.getUint32(0) !== 0x89504e47) throw new Error('PNG invalide');
  const width = dv.getUint32(16), height = dv.getUint32(20), type = bytes[25];
  const channels = { 2: 3, 6: 4 }[type];
  if (bytes[24] !== 8 || !channels || bytes[28] !== 0) throw new Error('format PNG non géré');
  const idat = [];
  for (let p = 8; p < bytes.length;) {
    const len = dv.getUint32(p);
    if (dv.getUint32(p + 4) === 0x49444154) idat.push(bytes.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const stride = width * channels, px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? px[dst + i - channels] : 0;
      const b = y ? px[dst + i - stride] : 0;
      let add = 0;
      if (f === 1) add = a;
      else if (f === 2) add = b;
      else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) { // Paeth
        const c = y && i >= channels ? px[dst + i - stride - channels] : 0;
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[dst + i] = raw[src + i] + add;
    }
  }
  return { width, height, channels, px };
}

/** Flou « boîte » séparable à fenêtre glissante : atténue le bruit (bâtiments, artefacts). */
function boxBlur(src, W, H, r) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length), k = 2 * r + 1;
  const pass = (from, to, n, lines, step, jump) => {
    for (let l = 0; l < lines; l++) {
      const o = l * jump, first = from[o], last = from[o + (n - 1) * step];
      let s = first * (r + 1);
      for (let i = 1; i <= r; i++) s += from[o + Math.min(i, n - 1) * step];
      for (let i = 0; i < n; i++) {
        to[o + i * step] = s / k;
        s += (i + r + 1 < n ? from[o + (i + r + 1) * step] : last) - (i - r >= 0 ? from[o + (i - r) * step] : first);
      }
    }
  };
  pass(src, tmp, W, H, 1, W);
  pass(tmp, out, H, W, W, 1);
  return out;
}

// --- Échantillonnage ----------------------------------------------------------------------

/**
 * Échantillonneur bilinéaire. Deux types de grilles :
 *  - mosaïque de tuiles Web Mercator (Terrarium) ;
 *  - kind « geo » : grille régulière en lat/lon (IGN), avec repli sur dem.fallback, recalé de
 *    dem.bias mètres, là où l'IGN n'a pas de donnée.
 */
export function makeSampler(dem) {
  const fb = dem.fallback ? makeSampler(dem.fallback) : null;
  const { W, H, data, bias = 0 } = dem;
  const bil = (px, py) => {
    px = Math.min(Math.max(px, 0), W - 1.001);
    py = Math.min(Math.max(py, 0), H - 1.001);
    const ix = Math.floor(px), iy = Math.floor(py);
    const fx = px - ix, fy = py - iy;
    const i = iy * W + ix;
    const a = data[i], b = data[i + 1], c = data[i + W], d = data[i + W + 1];
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  };
  if (dem.kind === 'geo') {
    const { s, w, n, e } = dem;
    return (lat, lon) => {
      const v = bil(((lon - w) / (e - w)) * W - 0.5, ((n - lat) / (n - s)) * H - 0.5);
      return Number.isFinite(v) || !fb ? v : fb(lat, lon) + bias;
    };
  }
  const { z, x0, y0 } = dem;
  return (lat, lon) => bil((lonToTileX(lon, z) - x0) * TILE - 0.5, (latToTileY(lat, z) - y0) * TILE - 0.5);
}

// --- IGN RGE ALTI (France) ------------------------------------------------------------------
// Licence ouverte Etalab, service WMS raster de la Géoplateforme.

const IGN = 'https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES&STYLES=&CRS=EPSG:4326&FORMAT=image/x-bil;bits=32';
const SLAB_LAT = 0.02, SLAB_LON = 0.03, SLAB = 256; // dalle ≈ 2,2 km, pas ≈ 8,7 m
const r5 = (v) => +v.toFixed(5);

export function inFrance(b) {
  return b.s > 41.2 && b.n < 51.3 && b.w > -5.6 && b.e < 9.9;
}

/**
 * Une dalle arrive en ~0,5 s, mais une sur dix traîne parfois 10 s. Passé 1,5 s, on la redemande
 * en parallèle (jusqu'à 4 fois) et on garde la première réponse. Le paramètre _r distingue les
 * requêtes pour le navigateur ; le service worker l'ignore dans sa clé de cache.
 */
function hedged(url, signal) {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop);
  const copies = [0, 1500, 3500, 6000].map(async (delay, i) => {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return fetchRetry(i ? `${url}&_r=${i}` : url, { signal: ctrl.signal, ms: 12000 - delay, tries: 1 });
  });
  return Promise.any(copies).catch((e) => {
    throw signal?.aborted ? new DOMException('Zone remplacée', 'AbortError') : e.errors?.[0] || e;
  }).finally(() => { ctrl.abort(); signal?.removeEventListener('abort', stop); });
}

/**
 * Grille IGN couvrant la bbox, assemblée par dalles. Les dalles qui ne répondent pas sont
 * laissées vides (repli recalé sur Terrarium) ; renvoie null s'il en manque trop.
 */
export async function loadIgn(b, terrarium, { signal, onProgress, log = () => {} } = {}) {
  const i0 = Math.floor(b.s / SLAB_LAT), i1 = Math.floor(b.n / SLAB_LAT);
  const j0 = Math.floor(b.w / SLAB_LON), j1 = Math.floor(b.e / SLAB_LON);
  const nx = j1 - j0 + 1, ny = i1 - i0 + 1, W = nx * SLAB, H = ny * SLAB;
  const raw = new Uint32Array(W * H).fill(0x7fc00000); // NaN
  const jobs = [];
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) jobs.push([i, j]);
  let done = 0, missing = 0;
  await pool(jobs, 12, async ([i, j]) => {
    const url = `${IGN}&BBOX=${r5(i * SLAB_LAT)},${r5(j * SLAB_LON)},${r5((i + 1) * SLAB_LAT)},${r5((j + 1) * SLAB_LON)}&WIDTH=${SLAB}&HEIGHT=${SLAB}`;
    try {
      const buf = await hedged(url, signal);
      if (buf?.byteLength !== SLAB * SLAB * 4) throw new Error('taille inattendue');
      const px = new Uint32Array(buf);
      for (let r = 0; r < SLAB; r++) raw.set(px.subarray(r * SLAB, (r + 1) * SLAB), ((i1 - i) * SLAB + r) * W + (j - j0) * SLAB);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      missing++;
    }
    onProgress?.(++done / jobs.length);
  });
  if (missing) log(`IGN : ${missing}/${jobs.length} dalles manquantes`);
  if (missing > jobs.length * 0.25) return null;
  const grid = { kind: 'geo', s: i0 * SLAB_LAT, n: (i1 + 1) * SLAB_LAT, w: j0 * SLAB_LON, e: (j1 + 1) * SLAB_LON, W, H };
  return validateIgn(grid, raw, terrarium);
}

/**
 * Vérifie la grille IGN contre Terrarium (même ordre de grandeur, données présentes), choisit le
 * bon boutisme et mesure le décalage entre les deux modèles. Renvoie null si inutilisable.
 */
export function validateIgn(grid, raw, terrarium) {
  const ref = makeSampler(terrarium);
  for (const swap of [false, true]) {
    if (swap) for (let i = 0; i < raw.length; i++) { const v = raw[i]; raw[i] = (v << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | (v >>> 24); }
    const data = Float32Array.from(new Float32Array(raw.buffer), (v) => (v > -1000 && v < 9000 ? v : NaN)); // -99999 = pas de donnée
    const at = makeSampler({ ...grid, data });
    const diffs = [];
    const n = 16;
    for (let i = 1; i < n; i++) for (let j = 1; j < n; j++) {
      const lat = grid.s + (grid.n - grid.s) * i / n, lon = grid.w + (grid.e - grid.w) * j / n;
      const d = at(lat, lon) - ref(lat, lon);
      if (Number.isFinite(d)) diffs.push(d);
    }
    if (diffs.length < (n - 1) ** 2 * 0.5) continue;
    diffs.sort((a, b) => a - b);
    const bias = diffs[diffs.length >> 1];
    if (Math.abs(bias) > 25 || diffs[Math.floor(diffs.length * 0.9)] - diffs[Math.floor(diffs.length * 0.1)] > 120) continue;
    return { ...grid, data: smoothNaN(cleanCoast(data, grid.W, grid.H), grid.W, grid.H), fallback: terrarium, bias };
  }
  return null;
}

/**
 * Bords de mer. Le service mélange la valeur « pas de donnée » (-99999) aux cases qui touchent le
 * vide : il en sort des altitudes de -5 à -990 m, donc de faux trous que la recherche prenait pour
 * des côtes. On écarte cette rangée, puis on prolonge l'altitude du rivage sur ~100 m (quais,
 * jetées) ; au-delà, le relief mondial prend le relais.
 */
export function cleanCoast(data, W, H, rings = 12) {
  const around = (i, fn) => {
    const x = i % W, y = (i - x) / W;
    for (let yy = Math.max(0, y - 1); yy <= y + 1 && yy < H; yy++) for (let xx = Math.max(0, x - 1); xx <= x + 1 && xx < W; xx++) fn(yy * W + xx);
  };
  const out = data.slice();
  let edge = new Set(); // cases vides qui touchent une case valable
  for (let i = 0; i < data.length; i++) if (data[i] !== data[i]) around(i, (j) => { out[j] = NaN; });
  for (let i = 0; i < out.length; i++) if (out[i] === out[i] && out[i] < -20) out[i] = NaN; // rien d'aussi bas en France
  for (let i = 0; i < out.length; i++) if (out[i] !== out[i]) around(i, (j) => { if (out[j] === out[j]) edge.add(i); });
  for (let r = 0; r < rings && edge.size; r++) {
    const fill = [...edge].map((i) => { let s = 0, k = 0; around(i, (j) => { if (out[j] === out[j]) { s += out[j]; k++; } }); return [i, s / k]; });
    for (const [i, v] of fill) out[i] = v;
    edge = new Set();
    for (const [i] of fill) around(i, (j) => { if (out[j] !== out[j]) edge.add(j); });
  }
  return out;
}

/** Léger lissage 3×3 qui ignore les cases sans donnée. */
function smoothNaN(src, W, H) {
  const out = new Float32Array(src.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0, k = 0;
    for (let yy = Math.max(0, y - 1); yy <= y + 1 && yy < H; yy++) for (let xx = Math.max(0, x - 1); xx <= x + 1 && xx < W; xx++) {
      const v = src[yy * W + xx];
      if (v === v) { s += v; k++; }
    }
    out[y * W + x] = k ? s / k : NaN;
  }
  return out;
}

// --- Relief pour l'affichage ----------------------------------------------------------------

/**
 * Grille allégée pour dessiner le relief sur la carte : altitudes au-dessus du minimum, dans le
 * plan Web Mercator, avec sa position en mètres autour du centre (voir geo.js, localFrame).
 */
export function reliefGrid(terrarium, frame, max = 640) {
  const { z, x0, y0, W, H, data } = terrarium;
  const step = Math.max(1, Math.ceil(Math.max(W, H) / max));
  const w = Math.floor(W / step), h = Math.floor(H / step);
  const out = new Float32Array(w * h);
  let lo = Infinity, hi = -Infinity;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) s += data[(y * step + dy) * W + x * step + dx];
    out[y * w + x] = s / (step * step);
  }
  const world = 2 ** z * TILE; // largeur du monde en pixels à ce zoom
  // Généralisation, comme sur une carte topo : sans elle, les immeubles font des îlots de courbes.
  const cell = (step / world) * frame.k, r = Math.round(40 / cell);
  if (r) for (let k = 0; k < 2; k++) { blur(out, w, h, r, 1, w); blur(out, h, w, r, w, 1); }
  for (const v of out) { if (v < lo) lo = v; if (v > hi) hi = v; }
  for (let i = 0; i < out.length; i++) out[i] -= lo;
  return {
    data: out, w, h, lo, range: hi - lo,
    x: (x0 * TILE / world - frame.x0) * frame.k, y: (y0 * TILE / world - frame.y0) * frame.k,
    sw: (w * step / world) * frame.k, sh: (h * step / world) * frame.k,
  };
}

/** Moyenne glissante sur 2r+1 valeurs, le long de lignes de n points espacés de `step`. */
function blur(a, n, lines, r, step, stride) {
  const line = new Float32Array(n), at = (i) => line[Math.max(0, Math.min(n - 1, i))];
  for (let l = 0; l < lines; l++) {
    for (let i = 0; i < n; i++) line[i] = a[l * stride + i * step];
    let s = 0;
    for (let i = -r; i <= r; i++) s += at(i);
    for (let i = 0; i < n; i++) { a[l * stride + i * step] = s / (2 * r + 1); s += at(i + r + 1) - at(i - r); }
  }
}
