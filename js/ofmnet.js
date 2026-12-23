// Réseau praticable à pied construit à partir des tuiles vectorielles OpenFreeMap
// (couche « transportation » d'OpenMapTiles, zoom 14). Tourne dans js/worker.js.
// Les tuiles sont servies par un CDN rapide et mises en cache par le service worker.
//
// Les tuiles sont simplifiées : des sommets de jonction manquent (une rue s'arrête contre une
// autre sans point commun, deux rues se croisent sans sommet). On recalcule donc la topologie :
// - croisement de deux segments au même niveau (hors ponts / tunnels) → nœud commun ;
// - extrémité libre à moins d'un mètre environ d'un autre segment → raccrochée à ce segment ;
// - rues coupées au bord des tuiles → recollées (tolérance un peu plus large).
// Résultat : des « ways » (nodes, geometry, tags) prêts pour js/graph.js.
import Pbf from '../vendor/mvt/pbf.js';
import { VectorTile } from '../vendor/mvt/vector-tile.js';
import { localFrame, WORLD_M } from './geo.js';

const Z = 14, EXT = 4096, WORLD = EXT * 2 ** Z;
const PARALLEL = 8;
const TILE_MS = 15000; // délai maximal par tuile, avant nouvel essai
const TOL = 2;         // raccord d'une extrémité libre (unités de tuile, ~0,8 m à Paris)
const TOL_EDGE = 6;    // raccord au bord d'une tuile
const CELL = 64;       // grille d'index spatial (unités)

const lon2x = (lon) => ((lon + 180) / 360) * WORLD;
const lat2y = (lat) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD; };
const x2lon = (x) => (x / WORLD) * 360 - 180;
const y2lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI;

/** fetch avec délai maximal, annulation et trois essais. */
export async function fetchRetry(url, { signal, ms = TILE_MS, tries = 3 } = {}) {
  for (let attempt = 1; ; attempt++) {
    const ctrl = new AbortController();
    const stop = () => ctrl.abort();
    signal?.addEventListener('abort', stop);
    const timer = setTimeout(stop, ms);
    try {
      if (signal?.aborted) stop();
      const r = await fetch(url, { signal: ctrl.signal });
      if (r.status === 204 || r.status === 404) return null; // rien ici (mer…)
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.arrayBuffer(); // le corps compte dans le délai
    } catch (e) {
      if (signal?.aborted) throw new DOMException('Zone remplacée', 'AbortError');
      if (attempt >= tries) throw new Error(e.name === 'AbortError' ? 'pas de réponse' : e.message);
      await new Promise((s) => setTimeout(s, 400 * attempt));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
}

let tileUrl = null; // modèle d'adresse des tuiles (daté : change à chaque mise à jour des données)
async function tileTemplate(signal) {
  if (!tileUrl) {
    const buf = await fetchRetry('https://tiles.openfreemap.org/planet', { signal });
    tileUrl = JSON.parse(new TextDecoder().decode(buf)).tiles[0];
  }
  return tileUrl;
}

// --- Étiquettes OpenMapTiles → étiquettes OSM attendues par le graphe -----------------------------
const PATHS = new Set(['footway', 'cycleway', 'steps', 'bridleway', 'path', 'pedestrian']);
function tagsOf(p) {
  if (p.indoor) return null;
  let highway;
  if (p.class === 'path') {
    if (!PATHS.has(p.subclass)) return null; // quais, couloirs, ascenseurs…
    highway = p.subclass;
  } else if (p.class === 'minor') highway = 'residential';
  else if (['primary', 'secondary', 'tertiary', 'service', 'track'].includes(p.class)) highway = p.class;
  else return null; // autoroutes, voies ferrées, chantiers…
  const tags = { highway };
  if (p.surface) tags.surface = p.surface;
  if (p.brunnel === 'bridge') tags.bridge = 'yes';
  if (p.brunnel === 'tunnel') tags.tunnel = 'yes';
  if (p.access) tags.access = p.access;
  if (p.foot) tags.foot = p.foot;
  if (p.service) tags.service = p.service;
  return tags;
}
/** Niveau : seuls les segments d'un même niveau se croisent vraiment. */
const levelOf = (p) => (p.brunnel === 'bridge' || p.brunnel === 'tunnel' ? `${p.brunnel}${p.layer ?? ''}` : `g${p.layer ?? 0}`);

// --- Découpe d'une polyligne au carré de la tuile (Liang-Barsky) -------------------------------------
function clipLine(pts, x0, y0, x1, y1) {
  const out = [];
  let cur = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    let t0 = 0, t1 = 1;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const clip = (p, q) => {
      if (p === 0) return q >= 0;
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
      return true;
    };
    if (!(clip(-dx, a[0] - x0) && clip(dx, x1 - a[0]) && clip(-dy, a[1] - y0) && clip(dy, y1 - a[1]))) { cur = null; continue; }
    const p = t0 > 0 ? [a[0] + t0 * dx, a[1] + t0 * dy, true] : a;
    const q = t1 < 1 ? [a[0] + t1 * dx, a[1] + t1 * dy, true] : b;
    if (!cur || t0 > 0) { cur = [p]; out.push(cur); }
    cur.push(q);
    if (t1 < 1) cur = null;
  }
  return out.filter((l) => l.length >= 2);
}

/**
 * Réseau du disque (centre [lat, lon], rayon en m).
 * onTile({ done, total, tile, lines }) : tuile reçue ; `tile` = son carré, `lines` = ses rues
 * (segments x0,y0,x1,y1 en mètres autour du centre), pour l'affichage pendant le chargement.
 */
export async function loadNetwork(center, radius, { onTile, onStart, signal } = {}) {
  const cx = lon2x(center[1]), cy = lat2y(center[0]);
  const frame = localFrame(center);
  const k = frame.scale * WORLD_M / WORLD;        // unités de tuile → mètres
  const r = radius / k;
  const circle = { cx, cy, r2: (r * 1.02) ** 2 };
  const jobs = [];
  for (let x = Math.floor((cx - r) / EXT); x * EXT <= cx + r; x++) {
    for (let y = Math.floor((cy - r) / EXT); y * EXT <= cy + r; y++) {
      // Distance du centre à la tuile : celles hors du disque ne sont pas téléchargées.
      const dx = Math.max(x * EXT - cx, 0, cx - (x + 1) * EXT), dy = Math.max(y * EXT - cy, 0, cy - (y + 1) * EXT);
      const d2 = dx * dx + dy * dy;
      if (d2 <= circle.r2) jobs.push({ x, y, d2 });
    }
  }
  jobs.sort((a, b) => a.d2 - b.d2); // du départ vers l'extérieur
  const total = jobs.length;
  const square = (t) => [(t.x * EXT - cx) * k, (t.y * EXT - cy) * k, EXT * k];
  onStart?.({ total, tiles: jobs.map(square) });
  const tpl = await tileTemplate(signal);

  const lines = [];   // { pts: [[x, y, bord?]], tags, level }
  const names = [];   // segments nommés : [x0, y0, x1, y1, nom]
  const pois = [];    // points d'eau et toilettes : { type: 'water' | 'wc', lat, lon }
  let done = 0, next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < jobs.length) {
      const i = next++, t = jobs[i];
      const url = tpl.replace('{z}', Z).replace('{x}', t.x).replace('{y}', t.y);
      const buf = await fetchRetry(url, { signal });
      const from = lines.length;
      if (buf) decodeTile(buf, t.x, t.y, lines, names, circle, pois);
      onTile?.({ done: ++done, total, index: i, lines: drawable(lines, from, cx, cy, k) });
    }
  }));
  return { elements: nodeAndExport(lines, names), tiles: total, pois };
}

/** Rues d'une tuile pour l'affichage : segments à plat, en mètres ; trottoirs et allées écartés. */
function drawable(lines, from, cx, cy, k) {
  const out = [];
  for (let i = from; i < lines.length; i++) {
    const { pts, tags } = lines[i];
    if (tags.highway === 'footway' || tags.highway === 'service' || tags.highway === 'steps' || tags.tunnel) continue;
    for (let j = 1; j < pts.length; j++) {
      out.push((pts[j - 1][0] - cx) * k, (pts[j - 1][1] - cy) * k, (pts[j][0] - cx) * k, (pts[j][1] - cy) * k);
    }
  }
  return Float32Array.from(out);
}

const POI = { drinking_water: 'water', toilets: 'wc' };

function decodeTile(buf, tx, ty, lines, names, circle, pois) {
  const inCircle = (pts) => pts.some((p) => (p[0] - circle.cx) ** 2 + (p[1] - circle.cy) ** 2 <= circle.r2);
  const vt = new VectorTile(new Pbf(buf));
  const ox = tx * EXT, oy = ty * EXT;
  const L = vt.layers.transportation;
  for (let i = 0; L && i < L.length; i++) {
    const f = L.feature(i);
    if (f.type !== 2) continue;
    const tags = tagsOf(f.properties);
    if (!tags) continue;
    const level = levelOf(f.properties);
    for (const g of f.loadGeometry()) {
      // Chaque tuile ne garde que sa part (sans le tampon), en coordonnées globales.
      for (const part of clipLine(g.map((p) => [p.x, p.y]), 0, 0, EXT, EXT)) {
        const pts = part.map((p) => [ox + p[0], oy + p[1], p[2] === true]);
        if (inCircle(pts)) lines.push({ pts, tags, level });
      }
    }
  }
  const Q = vt.layers.poi;
  for (let i = 0; Q && i < Q.length; i++) {
    const f = Q.feature(i), type = POI[f.properties.subclass];
    if (!type || f.type !== 1) continue;
    const p = f.loadGeometry()[0][0];
    if (p.x < 0 || p.y < 0 || p.x >= EXT || p.y >= EXT) continue; // le tampon appartient à la tuile voisine
    pois.push({ type, lat: +y2lat(oy + p.y).toFixed(6), lon: +x2lon(ox + p.x).toFixed(6) });
  }
  const N = vt.layers.transportation_name;
  for (let i = 0; N && i < N.length; i++) {
    const f = N.feature(i);
    const name = f.properties.name;
    if (!name || f.type !== 2) continue;
    for (const g of f.loadGeometry()) {
      for (let k = 1; k < g.length; k++) names.push([ox + g[k - 1].x, oy + g[k - 1].y, ox + g[k].x, oy + g[k].y, name]);
    }
  }
}

// --- Topologie ------------------------------------------------------------------------------------------
function nodeAndExport(lines, names) {
  // Segments indexés dans une grille.
  const segLine = [], segK = []; // segment s = sommets k et k+1 de la ligne segLine[s]
  const grid = new Map();
  const cellKey = (cx, cy) => cx * 1e6 + cy;
  const addToGrid = (s, a, b, pad = 0) => {
    const cx0 = Math.floor((Math.min(a[0], b[0]) - pad) / CELL), cx1 = Math.floor((Math.max(a[0], b[0]) + pad) / CELL);
    const cy0 = Math.floor((Math.min(a[1], b[1]) - pad) / CELL), cy1 = Math.floor((Math.max(a[1], b[1]) + pad) / CELL);
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
      const k = cellKey(cx, cy);
      let c = grid.get(k); if (!c) grid.set(k, (c = [])); c.push(s);
    }
  };
  lines.forEach((l, li) => {
    l.splits = null; // Map k → points à insérer après le sommet k : [t, x, y] (rare : créée à la demande)
    for (let k = 1; k < l.pts.length; k++) { const s = segLine.length; segLine.push(li); segK.push(k - 1); addToGrid(s, l.pts[k - 1], l.pts[k]); }
  });
  const near = (x, y, r, fn) => {
    const seen = new Set();
    for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++) {
      for (let cy = Math.floor((y - r) / CELL); cy <= Math.floor((y + r) / CELL); cy++) {
        for (const s of grid.get(cellKey(cx, cy)) || []) if (!seen.has(s)) { seen.add(s); fn(s); }
      }
    }
  };
  const P = (s) => { const li = segLine[s], k = segK[s], l = lines[li]; return [l.pts[k], l.pts[k + 1], l, k, li]; };
  const addSplit = (l, k, t, x, y) => {
    if (!(t > 1e-6 && t < 1 - 1e-6)) return;
    const m = l.splits || (l.splits = new Map());
    let a = m.get(k); if (!a) m.set(k, (a = [])); a.push([t, x, y]);
  };

  // 1) Croisements au même niveau sans sommet commun.
  for (const cell of grid.values()) {
    for (let i = 0; i < cell.length; i++) {
      const [a, b, la, ka, lia] = P(cell[i]);
      for (let j = i + 1; j < cell.length; j++) {
        const [c, d, lc, kc, lic] = P(cell[j]);
        if (la.level !== lc.level || (lia === lic && Math.abs(ka - kc) <= 1)) continue;
        const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
        const den = rx * sy - ry * sx;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
        if (t <= 1e-6 || t >= 1 - 1e-6 || u <= 1e-6 || u >= 1 - 1e-6) continue;
        const x = a[0] + t * rx, y = a[1] + t * ry;
        addSplit(la, ka, t, x, y); addSplit(lc, kc, u, x, y);
      }
    }
  }

  // 2) Extrémités libres posées contre un autre segment (jonction en T perdue, bord de tuile).
  const q = (v) => Math.round(v * 8);
  const vkey = (p) => `${q(p[0])},${q(p[1])}`;
  const used = new Map();
  for (const l of lines) for (const p of l.pts) used.set(vkey(p), (used.get(vkey(p)) || 0) + 1);
  lines.forEach((l, li) => {
    for (const end of [0, l.pts.length - 1]) {
      const p = l.pts[end];
      if (used.get(vkey(p)) > 1) continue;
      const tol = p[2] ? TOL_EDGE : TOL;
      let best = null, bestD = tol;
      near(p[0], p[1], tol, (s) => {
        const [a, b, lo, k, lio] = P(s);
        if (lio === li) return;
        const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
        const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
        const x = a[0] + t * dx, y = a[1] + t * dy, dd = Math.hypot(x - p[0], y - p[1]);
        if (dd < bestD) { bestD = dd; best = [lo, k, t, x, y]; }
      });
      if (!best) continue;
      const [lo, k, t, x, y] = best;
      if (t <= 1e-6) { p[0] = lo.pts[k][0]; p[1] = lo.pts[k][1]; } else if (t >= 1 - 1e-6) { p[0] = lo.pts[k + 1][0]; p[1] = lo.pts[k + 1][1]; } else {
        addSplit(lo, k, t, x, y); p[0] = x; p[1] = y;
      }
    }
  });

  // 3) Noms : segment nommé le plus proche du milieu de chaque ligne.
  const ngrid = new Map();
  names.forEach((s, i) => {
    const cx = Math.floor((s[0] + s[2]) / 2 / CELL), cy = Math.floor((s[1] + s[3]) / 2 / CELL);
    const k = cellKey(cx, cy); let c = ngrid.get(k); if (!c) ngrid.set(k, (c = [])); c.push(i);
  });
  const nameAt = (x, y) => {
    let best = null, bestD = 3;
    for (let cx = Math.floor(x / CELL) - 1; cx <= Math.floor(x / CELL) + 1; cx++) {
      for (let cy = Math.floor(y / CELL) - 1; cy <= Math.floor(y / CELL) + 1; cy++) {
        for (const i of ngrid.get(cellKey(cx, cy)) || []) {
          const [x0, y0, x1, y1, name] = names[i];
          const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy;
          const t = L2 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L2)) : 0;
          const d = Math.hypot(x0 + t * dx - x, y0 + t * dy - y);
          if (d < bestD) { bestD = d; best = name; }
        }
      }
    }
    return best;
  };

  // 4) Export : nœuds partagés = mêmes coordonnées (au 1/8 d'unité près).
  const ids = new Map();
  const S = 2 ** 26; // clé numérique unique (x, y arrondis), plus légère qu'un texte
  const x0 = q(lines[0]?.pts[0][0] ?? 0) - S / 2, y0 = q(lines[0]?.pts[0][1] ?? 0) - S / 2;
  const idOf = (x, y) => { const key = (q(x) - x0) * S + (q(y) - y0); let id = ids.get(key); if (id === undefined) ids.set(key, (id = ids.size)); return id; };
  const ways = [];
  for (let li = 0; li < lines.length; li++) {
    const l = lines[li];
    lines[li] = null; // libéré au fur et à mesure (mémoire du téléphone)
    const nodes = [], geometry = [];
    const add = (x, y) => {
      const id = idOf(x, y);
      if (nodes.length && nodes[nodes.length - 1] === id) return;
      nodes.push(id); geometry.push({ lat: y2lat(y), lon: x2lon(x) });
    };
    for (let k = 0; k < l.pts.length; k++) {
      add(l.pts[k][0], l.pts[k][1]);
      const sp = l.splits?.get(k);
      if (sp) for (const [, x, y] of sp.sort((a, b) => a[0] - b[0])) add(x, y);
    }
    if (nodes.length < 2) continue;
    const h = l.pts.length >> 1, a = l.pts[h - 1] || l.pts[0], b = l.pts[h];
    const name = nameAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    ways.push({ type: 'way', id: ways.length + 1, nodes, geometry, tags: name ? { ...l.tags, name } : l.tags });
  }
  return ways;
}
