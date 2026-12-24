// Construction du graphe piéton à partir des voies OSM, avec altitudes.

import { haversine, makeProjection } from './geo.js';

// Classes de voies
export const HW = {
  MAJOR: 0,     // primary
  SECONDARY: 1,
  TERTIARY: 2,
  MINOR: 3,     // residential, unclassified, service, road
  PEDESTRIAN: 4,
  TRACK: 5,
  PATH: 6,      // path, footway, bridleway, cycleway
  STEPS: 7,
};

const HW_CLASS = {
  primary: HW.MAJOR, primary_link: HW.MAJOR,
  secondary: HW.SECONDARY, secondary_link: HW.SECONDARY,
  tertiary: HW.TERTIARY, tertiary_link: HW.TERTIARY,
  unclassified: HW.MINOR, residential: HW.MINOR, service: HW.MINOR, road: HW.MINOR,
  living_street: HW.PEDESTRIAN, pedestrian: HW.PEDESTRIAN,
  track: HW.TRACK,
  path: HW.PATH, footway: HW.PATH, bridleway: HW.PATH, cycleway: HW.PATH,
  steps: HW.STEPS,
};

const PAVED = new Set(['paved', 'asphalt', 'concrete', 'concrete:plates', 'concrete:lanes',
  'paving_stones', 'sett', 'cobblestone', 'unhewn_cobblestone', 'metal', 'wood', 'chipseal',
  'bricks', 'tartan', 'artificial_turf', 'rubber']);
const UNPAVED = new Set(['unpaved', 'gravel', 'fine_gravel', 'dirt', 'ground', 'earth', 'grass',
  'mud', 'sand', 'compacted', 'pebblestone', 'rock', 'woodchips', 'grass_paver', 'stone', 'soil']);

export const SURF = { PAVED: 0, UNPAVED: 1 };

export function surfaceOf(tags) {
  const s = (tags.surface || '').split(';')[0];
  if (PAVED.has(s)) return SURF.PAVED;
  if (UNPAVED.has(s)) return SURF.UNPAVED;
  const hw = tags.highway;
  if (hw === 'track') return tags.tracktype === 'grade1' ? SURF.PAVED : SURF.UNPAVED;
  if (hw === 'path' || hw === 'bridleway') return SURF.UNPAVED;
  if (hw === 'footway' && (tags.footway === undefined) && tags.lit !== 'yes' && !tags.name) {
    // Sentier piéton sans indication : souvent un chemin en dehors des villes.
    return tags.sac_scale ? SURF.UNPAVED : SURF.PAVED;
  }
  return SURF.PAVED;
}

function isUsable(tags) {
  const hw = tags.highway;
  if (!(hw in HW_CLASS)) return false;
  if (tags.area === 'yes') return false;
  const foot = tags.foot;
  if (foot === 'no' || foot === 'private') return false;
  const access = tags.access;
  if ((access === 'private' || access === 'no') &&
    !(foot === 'yes' || foot === 'designated' || foot === 'permissive')) return false;
  if (hw === 'service' && /^(parking_aisle|driveway|drive-through)$/.test(tags.service || '')) return false;
  // Sentiers alpins difficiles exclus (course à pied).
  if (/^(demanding_alpine_hiking|difficult_alpine_hiking)$/.test(tags.sac_scale || '')) return false;
  if (tags.highway === 'path' && /^(horrible|very_horrible|impassable)$/.test(tags.smoothness || '')) return false;
  return true;
}

const SAMPLE_STEP = 15; // m

/** Dénivelés positif et négatif d'une série d'altitudes (lissage léger sur 3 points). */
export function gainLoss(eles, from = 0, to = eles.length) {
  const n = to - from;
  let up = 0, down = 0;
  if (n < 2) return [0, 0];
  let prev = eles[from];
  for (let i = from + 1; i < to; i++) {
    let e;
    if (i < to - 1 && n >= 4) e = (eles[i - 1] + eles[i] + eles[i + 1]) / 3;
    else e = eles[i];
    const d = e - prev;
    if (d > 0) up += d; else down -= d;
    prev = e;
  }
  return [up, down];
}

/**
 * D+ / D- « honnêtes » avec seuil d'hystérésis : une variation n'est comptée
 * qu'une fois confirmée de plus de `th` mètres (comme une montre GPS).
 * Renvoie aussi la liste des montées (gains) pour juger de leur taille.
 */
export function climbProfile(eles, th = 5) {
  const n = eles.length;
  const climbs = [], peaks = [];
  let up = 0, down = 0;
  if (n < 2) return { up, down, climbs, peaks };
  let lo = eles[0], hi = eles[0], base = eles[0], peak = eles[0], trend = 0, peakI = 0, hiI = 0;
  for (let i = 1; i < n; i++) {
    const e = eles[i];
    if (trend === 0) {
      if (e < lo) lo = e;
      if (e > hi) { hi = e; hiI = i; }
      if (e - lo >= th) { trend = 1; base = lo; peak = e; peakI = i; }
      else if (hi - e >= th) { trend = -1; base = hi; peak = e; peakI = i; }
    } else if (trend === 1) {
      if (e > peak) { peak = e; peakI = i; }
      else if (peak - e >= th) {
        climbs.push(peak - base); peaks.push(peakI); up += peak - base;
        base = peak; peak = e; peakI = i; trend = -1;
      }
    } else {
      if (e < peak) { peak = e; peakI = i; }
      else if (e - peak >= th) {
        down += base - peak;
        base = peak; peak = e; peakI = i; trend = 1;
      }
    }
  }
  if (trend === 1) { climbs.push(peak - base); peaks.push(peakI); up += peak - base; }
  else if (trend === -1) down += base - peak;
  return { up, down, climbs, peaks };
}

/**
 * Les montées telles qu'on les voit sur le profil (gains en m) : au moins un dixième du relief de la
 * sortie, et jamais moins de 10 m. Un replat ou une petite descente ne coupe donc pas un col en dix.
 */
export function mainClimbs(eles) {
  let min = Infinity, max = -Infinity;
  for (const e of eles) { if (e < min) min = e; if (e > max) max = e; }
  return climbProfile(eles, Math.max(10, (max - min) / 10)).climbs;
}

/** Valeur « sportive » des montées : < 6 m ne compte pas, ≥ 25 m compte pleinement. */
export function climbQuality(climbs) {
  let q = 0;
  for (const g of climbs) q += g * Math.min(1, Math.max(0, (g - 6) / 19));
  return q;
}

class Grow {
  constructor(Type, n = 1 << 16) { this.T = Type; this.a = new Type(n); this.n = 0; }
  push(v) {
    if (this.n === this.a.length) { const b = new this.T(this.a.length * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = v;
  }
  done() { return this.a.slice(0, this.n); }
}

/**
 * elements : tableau d'objets « way » d'Overpass (avec nodes + geometry).
 * elevAt(lat, lon) : altitude en m.
 */
export function buildGraph(elements, elevAt, center) {
  const ways = [];
  const seen = new Set();
  for (const el of elements) {
    if (el.type !== 'way' || !el.geometry || !el.nodes || seen.has(el.id)) continue;
    if (!el.tags || !isUsable(el.tags)) continue;
    // « out geom » peut contenir des null pour les nœuds hors bbox
    if (el.geometry.some((g) => !g)) continue;
    seen.add(el.id);
    ways.push(el);
  }

  // Nœuds de graphe : extrémités de voies et nœuds partagés.
  const use = new Map();
  for (const w of ways) {
    const ns = w.nodes;
    for (let i = 0; i < ns.length; i++) {
      const inc = i === 0 || i === ns.length - 1 ? 2 : 1;
      use.set(ns[i], (use.get(ns[i]) || 0) + inc);
    }
  }
  const index = new Map();
  const nLat = [], nLon = [];
  for (const w of ways) {
    for (let i = 0; i < w.nodes.length; i++) {
      const id = w.nodes[i];
      if (use.get(id) >= 2 && !index.has(id)) {
        index.set(id, nLat.length);
        nLat.push(w.geometry[i].lat);
        nLon.push(w.geometry[i].lon);
      }
    }
  }
  const N = nLat.length;
  const proj = makeProjection(center[0], center[1]);
  spatialOrder(index, nLat, nLon);
  const lat = Float64Array.from(nLat), lon = Float64Array.from(nLon);
  const x = new Float32Array(N), y = new Float32Array(N), elev = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const [px, py] = proj.toXY(lat[i], lon[i]);
    x[i] = px; y[i] = py;
    elev[i] = elevAt(lat[i], lon[i]);
  }

  bridgeElevations(ways, index, elev);

  // Arêtes
  const eU = new Grow(Int32Array), eV = new Grow(Int32Array), eLen = new Grow(Float32Array);
  const eUp = new Grow(Float32Array), eDown = new Grow(Float32Array);
  const eHw = new Grow(Uint8Array), eSurf = new Grow(Uint8Array), eStreet = new Grow(Int32Array);
  const streetIds = new Map();
  const eS0 = new Grow(Int32Array), eSn = new Grow(Int32Array);
  const sLat = new Grow(Float64Array, 1 << 18), sLon = new Grow(Float64Array, 1 << 18);
  const sEle = new Grow(Float32Array, 1 << 18);

  const tmpLat = [], tmpLon = [], tmpEle = [];
  for (const w of ways) {
    const t = w.tags;
    const hw = HW_CLASS[t.highway];
    // Identifiant de rue (nom, sinon référence) pour pénaliser les passages répétés
    const key = t.name || t.ref || null;
    let street = -1;
    if (key) { street = streetIds.get(key); if (street === undefined) { street = streetIds.size; streetIds.set(key, street); } }
    const surf = surfaceOf(t);
    // Ponts et tunnels : altitude interpolée entre les deux extrémités (voir bridgeElevations).
    const flat = isFlat(t);
    let start = 0;
    for (let i = 1; i < w.nodes.length; i++) {
      if (!index.has(w.nodes[i])) continue;
      const u = index.get(w.nodes[start]), v = index.get(w.nodes[i]);
      // Rééchantillonnage tous les ~15 m le long de la géométrie
      tmpLat.length = 0; tmpLon.length = 0; tmpEle.length = 0;
      let len = 0;
      tmpLat.push(w.geometry[start].lat); tmpLon.push(w.geometry[start].lon);
      for (let k = start + 1; k <= i; k++) {
        const a = w.geometry[k - 1], b = w.geometry[k];
        const d = haversine(a.lat, a.lon, b.lat, b.lon);
        const steps = Math.max(1, Math.round(d / SAMPLE_STEP));
        for (let s = 1; s <= steps; s++) {
          const f = s / steps;
          tmpLat.push(a.lat + (b.lat - a.lat) * f);
          tmpLon.push(a.lon + (b.lon - a.lon) * f);
        }
        len += d;
      }
      if (len < 0.5 && u === v) { start = i; continue; }
      // Plus raide qu'un escalier sur plus de 10 m : puits, ascenseur ou falaise, personne n'y court.
      const rise = Math.abs(elev[v] - elev[u]);
      if (rise > 10 && rise > 0.8 * len) { start = i; continue; }
      const m = tmpLat.length;
      if (flat) {
        const e0 = elev[u], e1 = elev[v];
        for (let s = 0; s < m; s++) tmpEle.push(e0 + (e1 - e0) * (m === 1 ? 0 : s / (m - 1)));
      } else {
        tmpEle.push(elev[u]);
        for (let s = 1; s < m - 1; s++) tmpEle.push(elevAt(tmpLat[s], tmpLon[s]));
        if (m > 1) tmpEle.push(elev[v]);
      }
      const [up, down] = gainLoss(tmpEle);
      eU.push(u); eV.push(v); eLen.push(Math.max(len, 0.5));
      eUp.push(up); eDown.push(down); eHw.push(hw); eSurf.push(surf); eStreet.push(street);
      eS0.push(sLat.n); eSn.push(m);
      for (let s = 0; s < m; s++) { sLat.push(tmpLat[s]); sLon.push(tmpLon[s]); sEle.push(tmpEle[s]); }
      start = i;
    }
  }

  const M = eU.n;
  const g = {
    N, M, lat, lon, x, y, elev, center,
    eu: eU.done(), ev: eV.done(), len: eLen.done(), up: eUp.done(), down: eDown.done(),
    hw: eHw.done(), surf: eSurf.done(), street: eStreet.done(), nStreets: streetIds.size, streetNames: [...streetIds.keys()], s0: eS0.done(), sn: eSn.done(),
    sLat: sLat.done(), sLon: sLon.done(), sEle: sEle.done(),
  };

  // Liste d'adjacence (CSR), graphe non orienté (un piéton peut emprunter les sens uniques).
  const deg = new Int32Array(N + 1);
  for (let e = 0; e < M; e++) { deg[g.eu[e] + 1]++; deg[g.ev[e] + 1]++; }
  for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
  const adjStart = deg.slice();
  const fill = deg.slice(0, N);
  const adjEdge = new Int32Array(2 * M), adjTo = new Int32Array(2 * M), adjRev = new Uint8Array(2 * M);
  for (let e = 0; e < M; e++) {
    let p = fill[g.eu[e]]++; adjEdge[p] = e; adjTo[p] = g.ev[e]; adjRev[p] = 0;
    p = fill[g.ev[e]]++; adjEdge[p] = e; adjTo[p] = g.eu[e]; adjRev[p] = 1;
  }
  Object.assign(g, { adjStart, adjEdge, adjTo, adjRev });
  g.grid = buildGrid(g, 250);
  labelComponents(g);
  findTwins(g);
  return g;
}

const isFlat = (t) => (!!t.bridge && t.bridge !== 'no') || (!!t.tunnel && t.tunnel !== 'no');

/**
 * Sur un pont ou dans un tunnel, le modèle de terrain donne l'altitude du fond de vallée ou de la
 * colline au-dessus. Les nœuds qui n'ont que des ponts ou tunnels autour d'eux reçoivent donc une
 * altitude interpolée de proche en proche entre les extrémités, qui sont, elles, au niveau du sol.
 * Cas particulier : le puits de secours, relié à la rue des dizaines de mètres plus haut (Lyon,
 * tunnel de la Croix-Rousse). Il ne doit pas hisser le tunnel jusqu'à la surface.
 */
function bridgeElevations(ways, index, elev) {
  const near = new Map(), ground = new Set(); // nœud → [voisin, longueur, …] ; nœuds posés au sol
  for (const w of ways) {
    const flat = isFlat(w.tags);
    let from = -1, len = 0;
    for (let i = 0; i < w.nodes.length; i++) {
      if (i && flat) len += haversine(w.geometry[i - 1].lat, w.geometry[i - 1].lon, w.geometry[i].lat, w.geometry[i].lon);
      const n = index.get(w.nodes[i]);
      if (n === undefined) continue;
      if (!flat) { ground.add(n); continue; }
      if (from >= 0) for (const [a, b] of [[from, n], [n, from]]) { let l = near.get(a); if (!l) near.set(a, (l = [])); l.push(b, Math.max(len, 0.5)); }
      from = n; len = 0;
    }
  }
  // Entrées : au sol, avec le tunnel ou le pont d'un seul côté. Tout le reste s'interpole, y compris
  // les galeries en cul-de-sac (elles prennent l'altitude du tunnel, pas celle de la colline).
  const inner = [...near].filter(([n, l]) => !ground.has(n) || l.length >= 4);
  const settle = (free) => {
    for (let it = 0; it < 500; it++) {
      let moved = 0;
      for (const [n, l] of free) {
        let s = 0, k = 0;
        for (let i = 0; i < l.length; i += 2) { s += elev[l[i]] / l[i + 1]; k += 1 / l[i + 1]; }
        const e = s / k; moved = Math.max(moved, Math.abs(e - elev[n])); elev[n] = e;
      }
      if (moved < 0.02) return;
    }
  };
  // Premier passage sans tenir compte des accès intermédiaires ; ceux qui retombent près du sol sont
  // de vraies entrées, les autres (plus de 8 m sous la surface) des puits.
  const access = inner.filter(([n]) => ground.has(n)), dem = access.map(([n]) => elev[n]);
  settle(inner);
  const real = new Set();
  access.forEach(([n], i) => { if (dem[i] - elev[n] <= 8) { elev[n] = dem[i]; real.add(n); } });
  if (real.size) settle(inner.filter(([n]) => !real.has(n)));
}

/**
 * Renumérote les nœuds selon une courbe de Morton (Z) : des nœuds voisins sur la carte le sont
 * aussi en mémoire, ce qui accélère nettement les recherches de chemin (cache du processeur).
 */
function spatialOrder(index, nLat, nLon) {
  const N = nLat.length;
  let s = Infinity, n = -Infinity, w = Infinity, e = -Infinity;
  for (let i = 0; i < N; i++) {
    if (nLat[i] < s) s = nLat[i]; if (nLat[i] > n) n = nLat[i];
    if (nLon[i] < w) w = nLon[i]; if (nLon[i] > e) e = nLon[i];
  }
  const spread = (v) => { // intercale des zéros entre les 15 bits de v
    v = (v | (v << 8)) & 0x00FF00FF; v = (v | (v << 4)) & 0x0F0F0F0F;
    v = (v | (v << 2)) & 0x33333333; return (v | (v << 1)) & 0x55555555;
  };
  const kx = 32767 / Math.max(e - w, 1e-9), ky = 32767 / Math.max(n - s, 1e-9);
  // Clé de Morton (30 bits) et indice réunis dans un double : tri natif, sans comparateur.
  const keys = new Float64Array(N);
  for (let i = 0; i < N; i++) keys[i] = (spread((nLon[i] - w) * kx | 0) + spread((nLat[i] - s) * ky | 0) * 2) * 2097152 + i;
  keys.sort();
  const rank = new Int32Array(N), la = nLat.slice(), lo = nLon.slice();
  for (let r = 0; r < N; r++) { const i = keys[r] % 2097152; rank[i] = r; nLat[r] = la[i]; nLon[r] = lo[i]; }
  for (const [id, i] of index) index.set(id, rank[i]);
}

/** Composantes connexes : évite d'accrocher le départ à un îlot isolé. */
function labelComponents(g) {
  const comp = new Int32Array(g.N).fill(-1);
  const sizes = [];
  const stack = new Int32Array(g.N);
  for (let s = 0; s < g.N; s++) {
    if (comp[s] >= 0) continue;
    const id = sizes.length;
    let top = 0, size = 0;
    stack[top++] = s; comp[s] = id;
    while (top) {
      const u = stack[--top]; size++;
      for (let p = g.adjStart[u]; p < g.adjStart[u + 1]; p++) {
        const v = g.adjTo[p];
        if (comp[v] < 0) { comp[v] = id; stack[top++] = v; }
      }
    }
    sizes.push(size);
  }
  g.comp = comp;
  g.compSize = Int32Array.from(sizes);
  g.mainSize = sizes.length ? Math.max(...sizes) : 0;
}

// --- Index spatial --------------------------------------------------------

function buildGrid(g, cell) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < g.N; i++) {
    if (g.x[i] < minX) minX = g.x[i]; if (g.x[i] > maxX) maxX = g.x[i];
    if (g.y[i] < minY) minY = g.y[i]; if (g.y[i] > maxY) maxY = g.y[i];
  }
  const cols = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
  const rows = Math.max(1, Math.ceil((maxY - minY) / cell) + 1);
  const count = new Int32Array(cols * rows + 1);
  const cellOf = (i) => Math.floor((g.y[i] - minY) / cell) * cols + Math.floor((g.x[i] - minX) / cell);
  for (let i = 0; i < g.N; i++) count[cellOf(i) + 1]++;
  for (let c = 0; c < cols * rows; c++) count[c + 1] += count[c];
  const fill = count.slice(0, cols * rows);
  const items = new Int32Array(g.N);
  for (let i = 0; i < g.N; i++) items[fill[cellOf(i)]++] = i;
  return { cell, cols, rows, minX, minY, start: count, items };
}

/** Itère sur les nœuds dans un rayon r autour de (px, py). */
export function forEachNear(g, px, py, r, fn) {
  const { cell, cols, rows, minX, minY, start, items } = g.grid;
  const c0 = Math.max(0, Math.floor((px - r - minX) / cell)), c1 = Math.min(cols - 1, Math.floor((px + r - minX) / cell));
  const r0 = Math.max(0, Math.floor((py - r - minY) / cell)), r1 = Math.min(rows - 1, Math.floor((py + r - minY) / cell));
  const r2 = r * r;
  for (let rr = r0; rr <= r1; rr++) {
    for (let cc = c0; cc <= c1; cc++) {
      const c = rr * cols + cc;
      for (let k = start[c]; k < start[c + 1]; k++) {
        const i = items[k];
        const dx = g.x[i] - px, dy = g.y[i] - py;
        if (dx * dx + dy * dy <= r2) fn(i, dx * dx + dy * dy);
      }
    }
  }
}

export function nearestNode(g, px, py, ok = () => true) {
  let best = -1, bestD = Infinity;
  for (let r = 200; best < 0 && r < 50000; r *= 2) {
    forEachNear(g, px, py, r, (i, d2) => { if (d2 < bestD && ok(i)) { bestD = d2; best = i; } });
  }
  return best;
}

/**
 * Voies jumelles : deux arêtes qui suivent le même axe à moins de 15 m l'une de l'autre (trottoir et
 * chaussée, deux sens d'un boulevard, piste cyclable). Les emprunter l'une après l'autre, c'est
 * repasser au même endroit. twins[twinStart[e] … twinStart[e + 1]] : jumelles de l'arête e.
 */
function findTwins(g) {
  const { M, eu, ev, s0, sn, sLat, sLon, len } = g, CELL = 23, WIDE = 15; // CELL ≥ WIDE + un demi-segment : les 9 cases autour suffisent
  const { toXY } = makeProjection(...g.center);
  const n = sLat.length, X = new Float32Array(n), Y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = toXY(sLat[i], sLon[i]); X[i] = p[0]; Y[i] = p[1]; }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { if (X[i] < x0) x0 = X[i]; if (X[i] > x1) x1 = X[i]; if (Y[i] < y0) y0 = Y[i]; if (Y[i] > y1) y1 = Y[i]; }
  const W = Math.floor((x1 - x0) / CELL) + 1, H = Math.floor((y1 - y0) / CELL) + 1;
  // Segments (un par point sauf le dernier de chaque arête) rangés par case de leur milieu (15 m au plus).
  const owner = new Int32Array(n).fill(-1), cellOf = new Int32Array(n).fill(-1), start = new Int32Array(W * H + 1);
  for (let e = 0; e < M; e++) for (let i = s0[e]; i < s0[e] + sn[e] - 1; i++) {
    owner[i] = e;
    const c = Math.floor(((Y[i] + Y[i + 1]) / 2 - y0) / CELL) * W + Math.floor(((X[i] + X[i + 1]) / 2 - x0) / CELL);
    cellOf[i] = c; start[c + 1]++;
  }
  for (let c = 0; c < W * H; c++) start[c + 1] += start[c];
  const fill = start.slice(), items = new Int32Array(start[W * H]);
  for (let i = 0; i < n; i++) if (cellOf[i] >= 0) items[fill[cellOf[i]]++] = i;

  const pairs = []; // e, jumelle, …
  const hits = new Uint8Array(M), touched = [];
  for (let e = 0; e < M; e++) {
    if (len[e] < 12) continue; // traversées, raccords
    const segs = sn[e] - 1, tests = Math.min(5, segs);
    for (let t = 0; t < tests; t++) {
      const i = s0[e] + Math.floor(((t + 0.5) / tests) * segs), px = (X[i] + X[i + 1]) / 2, py = (Y[i] + Y[i + 1]) / 2;
      const dx = X[i + 1] - X[i], dy = Y[i + 1] - Y[i], dl = Math.hypot(dx, dy) || 1;
      const cx = Math.floor((px - x0) / CELL), cy = Math.floor((py - y0) / CELL);
      for (let yy = Math.max(0, cy - 1); yy <= cy + 1 && yy < H; yy++) for (let xx = Math.max(0, cx - 1); xx <= cx + 1 && xx < W; xx++) {
        for (let q = start[yy * W + xx]; q < start[yy * W + xx + 1]; q++) {
          const j = items[q], f = owner[j];
          if (f === e) continue;
          const ux = X[j + 1] - X[j], uy = Y[j + 1] - Y[j], l2 = ux * ux + uy * uy;
          if (l2 < 1) continue;
          const u = ((px - X[j]) * ux + (py - Y[j]) * uy) / l2;
          if (u < -0.05 || u > 1.05) continue; // à côté du segment, pas dans son prolongement
          const ox = px - X[j] - u * ux, oy = py - Y[j] - u * uy;
          if (ox * ox + oy * oy > WIDE * WIDE || Math.abs(dx * ux + dy * uy) < 0.88 * dl * Math.sqrt(l2)) continue;
          if (hits[f] & 128) continue; // déjà compté pour ce point
          if (!hits[f]) touched.push(f);
          hits[f] = (hits[f] + 1) | 128;
        }
      }
      for (const f of touched) hits[f] &= 127;
    }
    for (const f of touched) {
      // Bouts d'une même voie qui se suivent : jamais jumeaux.
      const linked = eu[f] === eu[e] || eu[f] === ev[e] || ev[f] === eu[e] || ev[f] === ev[e];
      if (hits[f] >= Math.max(1, tests * 0.5) && !(linked && tests < 3)) pairs.push(e, f);
      hits[f] = 0;
    }
    touched.length = 0;
  }
  // Relation rendue symétrique : une longue chaussée est jumelle de chaque bout de trottoir qui la longe.
  const count = new Int32Array(M + 1);
  for (let k = 0; k < pairs.length; k += 2) { count[pairs[k] + 1]++; count[pairs[k + 1] + 1]++; }
  for (let e = 0; e < M; e++) count[e + 1] += count[e];
  const at = count.slice(), twins = new Int32Array(pairs.length);
  for (let k = 0; k < pairs.length; k += 2) { twins[at[pairs[k]]++] = pairs[k + 1]; twins[at[pairs[k + 1]]++] = pairs[k]; }
  g.twinStart = count; g.twins = twins;
}
