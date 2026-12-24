// Moteur d'optimisation : boucles à fort D+ et répétitions de côte.
// Heuristiques rapides (quelques secondes) plutôt qu'un optimum exact.

import { HW, SURF, climbProfile, climbQuality, forEachNear, mainClimbs, nearestNode } from './graph.js';
import { rng } from './geo.js';

// --- Préférences de surface ------------------------------------------------

/** Multiplicateur de coût d'une arête selon la préférence de surface. */
function surfaceMultipliers(g, pref, avoidStairs) {
  const m = new Float32Array(g.M);
  const climbOk = new Uint8Array(g.M);
  for (let e = 0; e < g.M; e++) {
    const hw = g.hw[e], paved = g.surf[e] === SURF.PAVED;
    let k = 1;
    if (hw === HW.MAJOR) k = 1.8;
    else if (hw === HW.SECONDARY) k = 1.35;
    else if (hw === HW.TERTIARY) k = 1.1;
    else if (hw === HW.STEPS) k = avoidStairs ? 8 : 1.5;
    let ok = hw !== HW.MAJOR && !(hw === HW.STEPS && avoidStairs);
    if (pref === 'road') {
      if (!paved) { k *= 3.5; ok = false; }
    } else if (pref === 'trail') {
      if (paved) {
        k *= hw === HW.PATH || hw === HW.PEDESTRIAN || hw === HW.TRACK ? 1.6 : 2.6;
        ok = false;
      } else if (hw === HW.TRACK || hw === HW.PATH) k *= 0.9;
    }
    m[e] = k;
    climbOk[e] = ok ? 1 : 0;
  }
  return { m, climbOk };
}

// --- Tas binaire min ---------------------------------------------------------

class Heap {
  constructor(n = 1024) { this.k = new Float64Array(n); this.v = new Int32Array(n); this.n = 0; }
  clear() { this.n = 0; }
  push(key, val) {
    if (this.n === this.k.length) {
      const k = new Float64Array(this.n * 2); k.set(this.k); this.k = k;
      const v = new Int32Array(this.n * 2); v.set(this.v); this.v = v;
    }
    let i = this.n++;
    const K = this.k, V = this.v;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (K[p] <= key) break;
      K[i] = K[p]; V[i] = V[p]; i = p;
    }
    K[i] = key; V[i] = val;
  }
  pop() { // renvoie la valeur ; la clé est dans this.top
    const K = this.k, V = this.v;
    const val = V[0]; this.top = K[0];
    const n = --this.n;
    if (n > 0) {
      const key = K[n], v = V[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && K[c + 1] < K[c]) c++;
        if (K[c] >= key) break;
        K[i] = K[c]; V[i] = V[c]; i = c;
      }
      K[i] = key; V[i] = v;
    }
    return val;
  }
}

// --- Routeur ------------------------------------------------------------------

const BETAS = [0, 5, 10, 16]; // intensité de l'attraction vers les pentes
const GREED = 4;              // gonflement de l'estimation de l'A* (1 = optimal mais très lent)

export class Router {
  constructor(g, surfacePref, { avoidStairs = false, avoidReuse = true, avoidSameStreet = true, hillCap = 0, maxClimbs = 0, noUturn = false } = {}) {
    this.g = g;
    this.maxClimbs = maxClimbs; // nombre de montées au plus (0 = sans limite)
    this.noUturn = noUturn;     // pénaliser les demi-tours (allers-retours en cul-de-sac)
    const { m, climbOk } = surfaceMultipliers(g, surfacePref, avoidStairs);
    this.mult = m;
    this.climbOk = climbOk;
    this.base = new Float32Array(g.M);
    for (let e = 0; e < g.M; e++) this.base[e] = g.len[e] * m[e];
    // Coûts « attirés par la pente » : une boucle a autant de D- que de D+,
    // on favorise donc les arêtes raides dans les deux sens.
    this.hillCost = BETAS.map((beta) => {
      const c = new Float32Array(g.M);
      let minF = Infinity;
      for (let e = 0; e < g.M; e++) {
        // Pente « fiable » : sur une arête courte le bruit du MNT domine, on
        // n'utilise alors que la différence d'altitude entre ses extrémités.
        const l = g.len[e];
        const dz = Math.abs(g.elev[g.ev[e]] - g.elev[g.eu[e]]);
        let hil = l >= 80 ? (g.up[e] + g.down[e]) / l : dz / Math.max(l, 40);
        // Escaliers : une grande volée (Montmartre) est intéressante, un petit
        // escalier de quelques mètres ne doit pas attirer le parcours.
        if (g.hw[e] === HW.STEPS) hil = !avoidStairs && dz >= 6 ? dz / Math.max(l, 20) : 0;
        hil = Math.min(hil, 0.25);
        c[e] = this.base[e] / (1 + beta * hil);
        const f = c[e] / g.len[e];
        if (f < minF) minF = f;
      }
      return { c, minF };
    });
    const N = g.N;
    this.dist = new Float64Array(N);
    this.stamp = new Int32Array(N);
    this.closed = new Int32Array(N);
    this.prevP = new Int32Array(N); // index dans la liste d'adjacence
    this.cur = 1;
    this.heap = new Heap(1 << 14);
    this.used = new Uint8Array(g.M);
    this.streetUsed = new Uint8Array(g.nStreets + 1);
    // Pondérations (pas d'interdiction) contre les passages répétés
    this.avoidReuse = avoidReuse;
    this.reuseMul = avoidReuse ? 14 : 1.6;        // même tronçon, ou voie jumelle (voir graph.js, findTwins)
    this.streetMul = avoidSameStreet ? 3.5 : 1;   // même rue (nom OSM)
    this.hillCap = hillCap;                       // montées max sur une même côte (0 = illimité)
    this.dijkstraCount = 0;
  }

  resetUsage() { this.used.fill(0); this.streetUsed.fill(0); }
  markUsed(seg) {
    const { street, twins, twinStart } = this.g;
    for (const [e] of seg) {
      this.used[e] = 1;
      if (this.avoidReuse) for (let k = twinStart[e]; k < twinStart[e + 1]; k++) this.used[twins[k]] = 1;
      const st = street[e]; if (st >= 0) this.streetUsed[st] = 1;
    }
  }

  /** Arbre des plus courts chemins (coût surface) depuis src, borné en coût. */
  tree(src, maxCost) {
    const g = this.g, N = g.N;
    const cost = new Float64Array(N).fill(Infinity);
    const len = new Float64Array(N).fill(Infinity);
    const up = new Float32Array(N), down = new Float32Array(N);
    const prevP = new Int32Array(N).fill(-1);
    const heap = new Heap(1 << 14);
    cost[src] = 0; len[src] = 0;
    heap.push(0, src);
    while (heap.n) {
      const u = heap.pop();
      const cu = heap.top;
      if (cu > cost[u]) continue;
      if (cu > maxCost) break;
      for (let p = g.adjStart[u]; p < g.adjStart[u + 1]; p++) {
        const e = g.adjEdge[p], v = g.adjTo[p];
        const c = cu + this.base[e];
        if (c < cost[v]) {
          cost[v] = c; len[v] = len[u] + g.len[e];
          const rev = g.adjRev[p];
          up[v] = up[u] + (rev ? g.down[e] : g.up[e]);
          down[v] = down[u] + (rev ? g.up[e] : g.down[e]);
          prevP[v] = p;
          heap.push(c, v);
        }
      }
    }
    return { src, cost, len, up, down, prevP };
  }

  /** Chemin depuis la racine de l'arbre jusqu'à v : liste [arête, sens] (sens 1 = v→u). */
  treePath(t, v) {
    const g = this.g, out = [];
    while (v !== t.src) {
      const p = t.prevP[v];
      if (p < 0) return null;
      // p est l'entrée d'adjacence de u vers v
      out.push([g.adjEdge[p], g.adjRev[p]]);
      v = g.adjRev[p] ? g.ev[g.adjEdge[p]] : g.eu[g.adjEdge[p]];
    }
    return out.reverse();
  }

  /**
   * A* entre a et b avec coût « pente » et pénalité de réutilisation.
   * L'estimation de distance est volontairement gonflée (GREED) : le chemin n'est plus garanti
   * optimal, mais il est trouvé 5 à 10 fois plus vite. À temps égal, la recherche teste donc bien
   * plus de parcours et en trouve de meilleurs (mesuré : tests/bench.mjs).
   */
  leg(a, b, betaIdx) {
    if (a === b) return [];
    const g = this.g;
    const { street, adjStart, adjEdge, adjTo, x, y } = g;
    const { reuseMul, streetMul, streetUsed, dist, stamp, closed, prevP, heap, used } = this;
    const { c: C, minF } = this.hillCost[betaIdx];
    const tag = ++this.cur;
    const bx = x[b], by = y[b];
    const hf = minF * GREED;
    heap.clear();
    dist[a] = 0; stamp[a] = tag; prevP[a] = -1;
    heap.push(0, a);
    this.dijkstraCount++;
    let found = false;
    while (heap.n) {
      const u = heap.pop();
      if (closed[u] === tag) continue;
      closed[u] = tag;
      if (u === b) { found = true; break; }
      const du = dist[u];
      for (let p = adjStart[u], end = adjStart[u + 1]; p < end; p++) {
        const v = adjTo[p];
        if (closed[v] === tag) continue;
        const e = adjEdge[p];
        const st = street[e];
        const d = du + C[e] * (used[e] ? reuseMul : st >= 0 && streetUsed[st] ? streetMul : 1);
        if (stamp[v] !== tag || d < dist[v]) {
          stamp[v] = tag; dist[v] = d; prevP[v] = p;
          const dx = x[v] - bx, dy = y[v] - by;
          heap.push(d + Math.sqrt(dx * dx + dy * dy) * hf, v);
        }
      }
    }
    if (!found) return null;
    const out = [];
    let v = b;
    while (v !== a) {
      const p = prevP[v];
      const e = g.adjEdge[p], rev = g.adjRev[p];
      out.push([e, rev]);
      v = rev ? g.ev[e] : g.eu[e];
    }
    return out.reverse();
  }

  /** Points du tracé tous les STEP mètres, en mètres autour du centre (this.bx, this.by). Renvoie leur nombre. */
  resample(idx) {
    const { sLat, sLon, center } = this.g, ky = 111195, kx = ky * Math.cos(center[0] * Math.PI / 180);
    const X = this.bx || (this.bx = []), Y = this.by || (this.by = []);
    let n = 0, px = 0, py = 0, need = 0;
    for (let k = 0; k < idx.length; k++) {
      const x = (sLon[idx[k]] - center[1]) * kx, y = (sLat[idx[k]] - center[0]) * ky;
      if (k) {
        const d = Math.sqrt((x - px) * (x - px) + (y - py) * (y - py));
        let t = need;
        for (; t <= d; t += STEP) { X[n] = px + (x - px) * t / d; Y[n++] = py + (y - py) * t / d; }
        need = t - d;
      }
      px = x; py = y;
    }
    return n;
  }

  /**
   * Allers-retours : le tracé revient sur ses pas, sur la même voie ou sur une voie parallèle
   * (trottoir et chaussée, escalier et rue…). La détection est donc géométrique : autour de chaque
   * point, on regarde si l'avant et l'après se superposent.
   */
  backtracks(n) {
    const X = this.bx, Y = this.by, WIDE2 = 22 * 22;
    const near = (i, j) => { const dx = X[i] - X[j], dy = Y[i] - Y[j]; return dx * dx + dy * dy < WIDE2; };
    let uturns = 0, spur = 0;
    for (let i = 1; i < n - 1; i++) {
      let k = 1;
      while (i - k >= 0 && i + k < n && (near(i - k, i + k) || (i + k + 1 < n && near(i - k, i + k + 1)) || near(i - k, i + k - 1))) k++;
      if (k > 2) { uturns++; spur += (k - 1) * STEP; i += k; }
    }
    return { uturns, spur };
  }

  /**
   * Mètres parcourus là où le tracé est déjà passé, sur la même voie ou juste à côté dans le même axe,
   * à n'importe quel moment. Croiser son propre tracé ne compte pas, ni les 250 m autour du départ et
   * de l'arrivée (on ne peut pas toujours en sortir par deux chemins).
   */
  repeats(n) {
    const X = this.bx, Y = this.by, CELL = 20, WIDE2 = 15 * 15, FREE2 = 250 * 250, GAP = 8; // GAP : 160 m après
    const R = this.cells || (this.cells = this._cells(CELL)), { x0, y0, W, H, head } = R;
    const next = this.nextS || (this.nextS = []), where = this.whereS || (this.whereS = []);
    let dup = 0;
    for (let i = 0; i < n; i++) {
      const x = X[i], y = Y[i], cx = Math.floor((x - x0) / CELL), cy = Math.floor((y - y0) / CELL);
      where[i] = -1;
      if (cx < 1 || cy < 1 || cx >= W - 1 || cy >= H - 1) continue;
      const a = i ? i - 1 : 0, b = i < n - 1 ? i + 1 : i, ux = X[b] - X[a], uy = Y[b] - Y[a], ul = Math.sqrt(ux * ux + uy * uy) || 1;
      const s0 = (x - X[0]) ** 2 + (y - Y[0]) ** 2, s1 = (x - X[n - 1]) ** 2 + (y - Y[n - 1]) ** 2;
      let hit = s0 < FREE2 || s1 < FREE2;
      const free = hit;
      for (let yy = cy - 1; yy <= cy + 1 && !hit; yy++) for (let xx = cx - 1; xx <= cx + 1 && !hit; xx++) {
        for (let k = head[yy * W + xx]; k >= 0; k = next[k]) {
          if (i - k < GAP) continue;
          const dx = x - X[k], dy = y - Y[k];
          if (dx * dx + dy * dy > WIDE2) continue;
          const vx = X[k + 1] - X[k ? k - 1 : 0], vy = Y[k + 1] - Y[k ? k - 1 : 0];
          if (Math.abs(ux * vx + uy * vy) > 0.85 * ul * Math.sqrt(vx * vx + vy * vy)) { hit = true; break; }
        }
      }
      if (hit && !free) dup += STEP;
      const c = cy * W + cx;
      next[i] = head[c]; head[c] = i; where[i] = c;
    }
    for (let i = 0; i < n; i++) if (where[i] >= 0) head[where[i]] = -1;
    return dup;
  }
  _cells(size) {
    const { x, y } = this.g;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < x.length; i++) { if (x[i] < x0) x0 = x[i]; if (x[i] > x1) x1 = x[i]; if (y[i] < y0) y0 = y[i]; if (y[i] > y1) y1 = y[i]; }
    x0 -= 200; y0 -= 200;
    const W = Math.ceil((x1 + 200 - x0) / size), H = Math.ceil((y1 + 200 - y0) / size);
    return { x0, y0, W, H, head: new Int32Array(W * H).fill(-1) };
  }

  /** Statistiques d'un parcours (liste de traversées). */
  stats(path) {
    const g = this.g;
    let L = 0, reused = 0, unpaved = 0;
    const seen = new Map();
    const eles = this.eleBuf || (this.eleBuf = []);
    const idx = this.idxBuf || (this.idxBuf = []);
    eles.length = 0; idx.length = 0;
    // Passages répétés dans une même rue : une « visite » = suite d'arêtes de la même rue
    const visits = new Map();
    let revisit = 0, runStreet = -2, away = 0; // away : distance depuis qu'on a quitté la dernière rue nommée
    for (let k = 0; k < path.length; k++) {
      const [e, rev] = path[k];
      const s0 = g.s0[e], n = g.sn[e];
      for (let j = k ? 1 : 0; j < n; j++) { const i = rev ? s0 + n - 1 - j : s0 + j; eles.push(g.sEle[i]); idx.push(i); }
      L += g.len[e];
      const st = g.street[e];
      if (st < 0) away += g.len[e];
      else {
        if (st !== runStreet || away > 60) visits.set(st, (visits.get(st) || 0) + 1);
        runStreet = st; away = 0;
      }
      if (st >= 0 && visits.get(st) > 1) revisit += g.len[e];
      if (g.surf[e] === SURF.UNPAVED) unpaved += g.len[e];
      const c = seen.get(e) || 0;
      if (c > 0) reused += g.len[e];
      seen.set(e, c + 1);
    }
    const prof = climbProfile(eles);
    // Même côte gravie trop souvent : les sommets proches (< 300 m) comptent pour une même côte.
    let excess = 0;
    if (this.hillCap > 0) {
      const hills = []; // {x, y, gains[]}
      prof.climbs.forEach((gain, k) => {
        if (gain < 10) return;
        const i = idx[prof.peaks[k]];
        const x = (g.sLon[i] - g.center[1]) * 111320 * Math.cos(g.center[0] * Math.PI / 180), y = (g.sLat[i] - g.center[0]) * 110540;
        let h = hills.find((h) => Math.hypot(h.x - x, h.y - y) < 300);
        if (!h) { h = { x, y, gains: [] }; hills.push(h); }
        h.gains.push(gain);
      });
      for (const h of hills) {
        if (h.gains.length <= this.hillCap) continue;
        h.gains.sort((a, b) => b - a);
        excess += climbQuality(h.gains.slice(this.hillCap));
      }
    }
    const out = {
      L, up: prof.up, quality: climbQuality(prof.climbs), excess, reused, overlap: L > 0 ? reused / L : 0,
      revisit: L > 0 ? revisit / L : 0, unpaved,
    };
    // Nombre de montées limité : les montées (mainClimbs, comme « Montées » affiché) au-delà des N
    // plus grandes ne rapportent plus rien et coûtent ; quelques grandes montées plutôt que
    // beaucoup de petites.
    if (this.noUturn) {
      const n = this.resample(idx);
      Object.assign(out, this.backtracks(n));
      if (this.avoidReuse) out.dup = this.repeats(n);
    }
    if (this.maxClimbs > 0) {
      const gains = mainClimbs(eles).sort((a, b) => b - a);
      out.climbsOver = Math.max(0, gains.length - this.maxClimbs);
      out.extraQ = climbQuality(gains.slice(this.maxClimbs));
    }
    return out;
  }
}

// --- Montées (programmation dynamique sur le DAG des arêtes montantes) --------

const STEP = 20; // pas de rééchantillonnage des tracés (m)
const BUCKETS = [150, 250, 400, 650, 1000, 1500, 2200, 3200];
const NB = BUCKETS.length;
const bucketOf = (l) => { let b = 0; while (b < NB - 1 && l > BUCKETS[b]) b++; return b; };

/**
 * Pour chaque nœud et chaque tranche de longueur, la montée la plus haute qui
 * y aboutit en n'empruntant que des arêtes montantes. Coût linéaire.
 */
export function findClimbs(router, reach, { minGain = 8, minLen = 100, maxLen = 3200 } = {}) {
  const g = router.g, N = g.N, elev = g.elev;
  const start = new Int32Array(N * NB).fill(-1);
  const lenA = new Float32Array(N * NB);
  const prevN = new Int32Array(N * NB);
  const prevB = new Int8Array(N * NB);
  const edgeA = new Int32Array(N * NB);
  const revA = new Uint8Array(N * NB);
  const order = [];
  for (let i = 0; i < N; i++) if (reach(i)) order.push(i);
  order.sort((a, b) => elev[a] - elev[b]);

  const tryUpd = (v, nl, s, u, pb, e, rev) => {
    const slot = v * NB + bucketOf(nl);
    const cs = start[slot];
    if (cs >= 0) {
      const dg = elev[cs] - elev[s]; // >0 si le nouveau départ est plus bas
      if (dg < 0.05 && !(dg > -0.05 && nl < lenA[slot])) return;
    }
    start[slot] = s; lenA[slot] = nl; prevN[slot] = u; prevB[slot] = pb; edgeA[slot] = e; revA[slot] = rev;
  };

  for (const u of order) {
    const eu = elev[u];
    for (let p = g.adjStart[u]; p < g.adjStart[u + 1]; p++) {
      const e = g.adjEdge[p];
      if (!router.climbOk[e]) continue;
      const v = g.adjTo[p];
      if (elev[v] <= eu + 0.3) continue;
      const rev = g.adjRev[p];
      if ((rev ? g.up[e] : g.down[e]) > 2.5) continue; // pas de vraie descente dans la montée
      const l = g.len[e];
      if (l > maxLen) continue;
      tryUpd(v, l, u, u, -1, e, rev);
      for (let b = 0; b < NB; b++) {
        const slot = u * NB + b;
        if (start[slot] < 0) continue;
        const nl = lenA[slot] + l;
        if (nl > maxLen) continue;
        tryUpd(v, nl, start[slot], u, b, e, rev);
      }
    }
  }

  const climbs = [];
  for (let slot = 0; slot < N * NB; slot++) {
    const s = start[slot];
    if (s < 0) continue;
    const v = (slot / NB) | 0;
    const gain = elev[v] - elev[s];
    const len = lenA[slot];
    if (gain < minGain || len < minLen || gain / len > 0.35) continue; // > 35 % : artefact du MNT
    climbs.push({ slot, A: s, B: v, len, gain, grade: gain / len });
  }
  const path = (c) => {
    if (c.edges) return c.edges;
    const out = [];
    let slot = c.slot;
    for (;;) {
      out.push([edgeA[slot], revA[slot]]);
      if (prevB[slot] < 0) break;
      slot = prevN[slot] * NB + prevB[slot];
    }
    c.edges = out.reverse();
    return c.edges;
  };
  return { climbs, path };
}

/** Sélection gloutonne de montées peu redondantes (arêtes partagées < maxShare). */
function pickDistinct(list, pathOf, M, count, maxShare = 0.35) {
  const taken = new Uint8Array(M);
  const out = [];
  for (const c of list) {
    const p = pathOf(c);
    let shared = 0;
    for (const [e] of p) if (taken[e]) shared++;
    if (shared / p.length > maxShare) continue;
    for (const [e] of p) taken[e] = 1;
    out.push(c);
    if (out.length >= count) break;
  }
  return out;
}

const reversePath = (p) => p.slice().reverse().map(([e, r]) => [e, r ^ 1]);

// --- Parcours final -------------------------------------------------------------

/** Convertit une liste de traversées en tracé détaillé + profil. */
export function materialize(g, path, startNode) {
  const lat = [], lon = [], ele = [], dist = [];
  let d = 0;
  const pushPt = (la, lo, el) => {
    if (lat.length) d += fastDist(lat[lat.length - 1], lon[lon.length - 1], la, lo);
    lat.push(la); lon.push(lo); ele.push(el); dist.push(d);
  };
  if (!path.length) pushPt(g.lat[startNode], g.lon[startNode], g.elev[startNode]);
  for (let k = 0; k < path.length; k++) {
    const [e, rev] = path[k];
    const s0 = g.s0[e], n = g.sn[e];
    for (let j = 0; j < n; j++) {
      if (j === 0 && k > 0) continue;
      const i = rev ? s0 + n - 1 - j : s0 + j;
      pushPt(g.sLat[i], g.sLon[i], g.sEle[i]);
    }
  }
  const { up, down } = climbProfile(ele);
  let min = Infinity, max = -Infinity;
  for (const x of ele) { if (x < min) min = x; if (x > max) max = x; }
  return {
    lat: Float64Array.from(lat), lon: Float64Array.from(lon),
    ele: Float32Array.from(ele), dist: Float32Array.from(dist),
    distance: d, up, down, minEle: min, maxEle: max,
    bigClimbs: mainClimbs(ele).length,
  };
}

function fastDist(la1, lo1, la2, lo2) {
  const k = Math.cos(((la1 + la2) / 2) * Math.PI / 180);
  const dx = (lo2 - lo1) * k * 111194.93, dy = (la2 - la1) * 111194.93;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Tracé allégé (lat, lon entrelacés) pour l'animation de la recherche. */
export function pathCoords(g, path, startNode) {
  const out = [];
  let cur = startNode;
  out.push(g.lat[cur], g.lon[cur]);
  for (const [e, rev] of path) {
    const n = g.sn[e];
    if (n >= 5) { const i = g.s0[e] + (n >> 1); out.push(g.sLat[i], g.sLon[i]); }
    cur = rev ? g.eu[e] : g.ev[e];
    out.push(g.lat[cur], g.lon[cur]);
  }
  return Float32Array.from(out);
}

// --- Solveur principal -----------------------------------------------------------

export function solve(g, params, onProgress = () => {}) {
  const t0 = performance.now();
  const {
    startLatLon, mode = 'loop', dmin, dmax, surface = 'mixed', reps = 0,
    climbLen = 'auto', budgetMs = 3000, seed = 1, avoidStairs = false,
    avoidReuse = true, avoidSameStreet = true, hillCap = 2, maxClimbs = 0,
    endLatLon = null, // arrivée ailleurs qu'au départ
    hill = null,      // côte imposée : nœuds du pied au sommet, [lat, lon, lat, lon, …] (voir listHills)
    upTarget = 0, upTol = 0.1, // objectif « dénivelé » (0 = objectif distance, comportement d'origine)
  } = params;
  const goalUp = upTarget > 0 ? { target: upTarget, lo: upTarget * (1 - upTol), hi: upTarget * (1 + upTol) } : null;
  const rand = rng(seed);
  const circuit = mode === 'repeat' && reps > 0; // N répétitions de plusieurs côtes
  const router = new Router(g, surface, {
    avoidStairs,
    avoidReuse: circuit ? false : avoidReuse,
    avoidSameStreet: circuit ? false : avoidSameStreet,
    hillCap: circuit ? reps : mode === 'loop' ? hillCap : 0,
    maxClimbs: mode === 'loop' ? maxClimbs : 0,
    noUturn: mode === 'loop',
  });
  const [sx, sy] = project(g, startLatLon);
  // Départ accroché au réseau principal (pas à un îlot de chemins isolé)
  const minComp = Math.min(g.mainSize, Math.max(200, g.mainSize * 0.2));
  const s = nearestNode(g, sx, sy, (i) => g.compSize[g.comp[i]] >= minComp);
  if (s < 0) throw new Error('Aucune voie praticable près du point de départ.');
  const target = (dmin + dmax) / 2;
  const tree = router.tree(s, dmax * 2.2);
  // Arrivée : le même point, ou un autre du même réseau. treeEnd donne la distance qui reste jusqu'à elle.
  const end = endLatLon ? nearestNode(g, ...project(g, endLatLon), (i) => g.comp[i] === g.comp[s]) : s;
  const treeEnd = end === s ? tree : router.tree(end, dmax * 2.2);
  if (!(tree.len[end] <= dmax)) {
    throw new Error(isFinite(tree.len[end]) ? `L’arrivée est déjà à ${kmText(tree.len[end])} km par les rues : choisis une distance plus longue.`
      : 'L’arrivée est trop loin pour cette distance.');
  }
  const reach = (i) => tree.len[i] + treeEnd.len[i] <= dmax * 1.04;

  onProgress({ phase: 'climbs', t: performance.now() - t0 });
  const lenRange = {
    auto: [100, 3200], short: [100, 450], medium: [350, 1100], long: [900, 3200],
  }[climbLen] || [100, 3200];
  const { climbs, path: climbPath } = findClimbs(router, reach, {
    minGain: mode === 'repeat' ? 15 : 8, minLen: Math.max(lenRange[0], mode === 'repeat' ? 150 : 100), maxLen: lenRange[1],
  });
  const must = hill && climbFrom(g, router, hill);
  if (must) {
    const need = tree.len[must.A] + must.len + treeEnd.len[must.B];
    if (!(need <= dmax)) throw new Error(`Cette côte demande au moins ${isFinite(need) ? `${kmText(need)} km` : 'une distance plus longue'} depuis ton départ : augmente la distance.`);
  }

  const common = { startNode: s, snapDistance: Math.hypot(g.x[s] - sx, g.y[s] - sy) };
  let routes;
  if (mode === 'repeat' && !circuit) {
    routes = solveRepeats(g, router, tree, treeEnd, must ? [must] : climbs, climbPath, { dmin, dmax, target, reps, s, onProgress, goalUp });
  } else {
    routes = solveLoop(g, router, tree, climbs, climbPath, {
      dmin, dmax, target, s, end, treeEnd, must, budgetMs, rand, t0, onProgress,
      circuitReps: circuit ? reps : 0,
      wOverlap: circuit ? 0 : avoidReuse ? 1 : 0.25,
      wStreet: circuit ? 0 : avoidSameStreet ? 0.7 : 0,
      goalUp,
    });
  }
  return {
    ...common,
    routes: routes.map((r) => ({ ...r, ...materialize(g, r.path, s), path: undefined })),
    timeMs: performance.now() - t0,
    graph: { nodes: g.N, edges: g.M, climbs: climbs.length, dijkstra: router.dijkstraCount },
  };
}

function project(g, [lat, lon]) {
  const RAD = Math.PI / 180, R = 6371008.8;
  const [lat0, lon0] = g.center;
  return [(lon - lon0) * Math.cos(lat0 * RAD) * R * RAD, (lat - lat0) * R * RAD];
}

function distPenalty(L, dmin, dmax, upPerKm) {
  const dev = L < dmin ? dmin - L : L > dmax ? L - dmax : 0;
  // La plage est un engagement affiché à l'utilisateur : en sortir coûte d'emblée 25 points.
  return dev ? 25 + (dev / 1000) * (60 + 3 * upPerKm) : 0;
}

// --- Objectif « dénivelé » : atteindre la plage de D+ visée, puis le plus court possible ---
const GOAL_SHORT = 4;   // points perdus par mètre de D+ sous la valeur visée
const GOAL_UNDER = 8;   // … en plus, par mètre sous la marge
const GOAL_OVER = 2;    // … par mètre au-delà de la marge
const GOAL_KM = 15;     // … par kilomètre parcouru (départage : plus court = mieux)

/** Écart (m) entre un D+ et la plage visée ; 0 si dedans. */
const goalGap = (goal, up) => (up < goal.lo ? goal.lo - up : up > goal.hi ? up - goal.hi : 0);

/** Pénalité commune : D+ hors plage et longueur. */
function goalPenalty(goal, up, L) {
  return GOAL_SHORT * Math.max(0, goal.target - up) + GOAL_UNDER * Math.max(0, goal.lo - up)
    + GOAL_OVER * Math.max(0, up - goal.hi) + GOAL_KM * (L / 1000);
}

// --- Répétitions de côte -----------------------------------------------------------

function solveRepeats(g, router, tree, treeEnd, climbs, climbPath, { dmin, dmax, target, reps, s, onProgress, goalUp = null }) {
  const scored = [];
  for (const c of climbs) {
    // On rejoint l'extrémité la plus proche (pied ou sommet).
    const endA = tree.len[c.A] + treeEnd.len[c.A], endB = tree.len[c.B] + treeEnd.len[c.B];
    const E = endA <= endB ? c.A : c.B;
    const a = Math.min(endA, endB) / 2; // trajet moyen : départ → côte, puis côte → arrivée
    if (!isFinite(a)) continue;
    const approachUp = tree.up[E] + treeEnd.down[E]; // aller + retour
    let N;
    if (reps > 0) N = reps;
    else if (goalUp) {
      // Juste assez de répétitions pour atteindre le D+ visé.
      N = Math.ceil(Math.max(0, goalUp.target - approachUp) / c.gain);
      if (N < 1) N = 1;
      if (N > 60) N = 60;
    } else {
      N = Math.floor((dmax - 2 * a) / (2 * c.len));
      if (N < 1) N = 1;
      if (N > 60) N = 60;
    }
    const L = 2 * a + 2 * N * c.len;
    const est = N * c.gain + approachUp;
    // Le mode « côte » doit tirer son D+ des répétitions, pas du trajet d'accès.
    const approachPen = Math.max(0, 2 * a - 0.35 * L) / 1000 * 40;
    const score = goalUp
      ? goalUp.target - approachPen - goalPenalty(goalUp, est, L) - distPenalty(L, dmin, dmax, est / (L / 1000))
      : N * c.gain + 0.3 * approachUp - approachPen - distPenalty(L, dmin, dmax, est / (L / 1000));
    scored.push({ c, E, N, a, L, est, score });
  }
  scored.sort((x, y) => y.score - x.score);
  // Trois propositions variées : la meilleure côte courte, moyenne et longue
  // (puis les meilleures restantes si une catégorie est vide).
  const classOf = (x) => (x.c.len < 350 ? 0 : x.c.len < 800 ? 1 : 2);
  const firsts = [0, 1, 2].map((k) => scored.find((x) => classOf(x) === k)).filter(Boolean);
  const ordered = [...firsts.sort((a, b) => b.score - a.score), ...scored];
  const pick = pickDistinct(ordered, (x) => climbPath(x.c), g.M, 3, 0.15);
  // Côtes examinées, envoyées à l'interface pour l'animation de recherche.
  const explored = pickDistinct(scored, (x) => climbPath(x.c), g.M, 14, 0.5);
  onProgress({
    phase: 'climbs-explored',
    candidates: explored.map((x) => ({
      coords: pathCoords(g, climbPath(x.c), x.c.A), up: x.c.gain, L: x.c.len,
    })),
  });
  return pick.map((x) => {
    const climb = climbPath(x.c);
    const down = reversePath(climb);
    const approach = router.treePath(tree, x.E) || [];
    const path = [...approach];
    const fromTop = x.E === x.c.B;
    for (let i = 0; i < x.N; i++) {
      if (fromTop) path.push(...down, ...climb);
      else path.push(...climb, ...down);
    }
    path.push(...reversePath(router.treePath(treeEnd, x.E) || []));
    return {
      path,
      kind: 'repeat',
      climb: {
        length: x.c.len, gain: x.c.gain, grade: x.c.grade, reps: x.N,
        bottom: [g.lat[x.c.A], g.lon[x.c.A]], top: [g.lat[x.c.B], g.lon[x.c.B]],
        approach: tree.len[x.E], exit: treeEnd.len[x.E], name: nameOf(g, climb),
        coords: materialize(g, climb, x.c.A),
      },
      score: x.score,
    };
  });
}

// --- Boucle libre --------------------------------------------------------------------

export const DUP_OK = 120; // m : carrefours et raccords inévitables

function solveLoop(g, router, tree, climbs, climbPath, ctx) {
  const { dmin, dmax, s, end, treeEnd, must, budgetMs, rand, t0, onProgress, circuitReps = 0, wOverlap = 1, wStreet = 0.7, goalUp = null } = ctx;
  let { target } = ctx;
  const sx = g.x[s], sy = g.y[s];
  const now = () => performance.now() - t0;
  // Arrivée différente : vecteur départ → arrivée. Si les deux points sont proches au regard de la
  // distance demandée, le parcours reste presque une boucle et se construit comme telle.
  const vx = g.x[end] - sx, vy = g.y[end] - sy, D = Math.hypot(vx, vy);
  /** Position d'un point le long de l'axe départ → arrivée (0 → 1). */
  const along = (x, y) => (D > 0 ? Math.min(1, Math.max(0, ((x - sx) * vx + (y - sy) * vy) / (D * D))) : 0);

  // Montées candidates : faisables dans le budget distance, triées par « valeur ».
  const feas = climbs.filter((c) => tree.len[c.A] + c.len + treeEnd.len[c.B] <= dmax * 1.02);
  feas.forEach((c) => { c.value = c.gain * Math.sqrt(c.grade); });
  feas.sort((a, b) => b.value - a.value);
  if (must) { must.value = Infinity; feas.unshift(must); }
  const cands = pickDistinct(feas, climbPath, g.M, 120, 0.4);
  for (const c of cands) {
    c.ang = Math.atan2((g.y[c.A] + g.y[c.B]) / 2 - sy, (g.x[c.A] + g.x[c.B]) / 2 - sx);
  }

  if (circuitReps && !cands.length) throw new Error('Aucune côte assez marquée à proximité pour un circuit de répétitions.');
  if (goalUp) {
    // Distance de départ estimée d'après la densité des montées du coin (affinée ensuite).
    const dens = cands.slice(0, 20).map((c) => c.gain / c.len).sort((a, b) => a - b);
    const d = dens.length ? Math.min(0.08, Math.max(0.008, 0.45 * dens[dens.length >> 1])) : 0.015;
    target = Math.min(dmax * 0.9, Math.max(dmin, tree.len[end] * 1.1, goalUp.target / d));
  }
  const r0 = target / (2 * Math.PI);
  const straight = D > target * 0.2; // assez loin pour raisonner le long de l'axe
  const bulge = Math.sqrt(Math.max((0.1 * target) ** 2, (target / 2.6) ** 2 - (D / 2) ** 2)); // écart possible à l'axe
  // Hors objectif : la distance (mode d'origine) ou le D+ (objectif dénivelé).
  const outOfRange = goalUp ? (res) => goalGap(goalUp, res.up) > 0 : (res) => res.L < dmin || res.L > dmax;

  // Accroche un point à un nœud accessible, en privilégiant le haut ou le bas.
  const snap = (px, py, role, rad) => {
    let best = -1, bestV = -Infinity;
    forEachNear(g, px, py, rad, (i, d2) => {
      if (!(tree.len[i] + treeEnd.len[i] <= dmax)) return;
      // Parcours varié : pas de point de passage au bout d'une impasse (il imposerait un demi-tour).
      if (!circuitReps && g.adjStart[i + 1] - g.adjStart[i] <= 1) return;
      const e = g.elev[i];
      const v = (role === 'high' ? e : role === 'low' ? -e : 0) - Math.sqrt(d2) * 0.004;
      if (v > bestV) { bestV = v; best = i; }
    });
    if (best < 0) best = nearestNode(g, px, py, (i) => tree.len[i] + treeEnd.len[i] <= dmax);
    return best;
  };

  const angleOf = (el) => el.t === 'c' ? el.c.ang : Math.atan2(g.y[el.n] - sy, g.x[el.n] - sx);
  const alongOf = (el) => (el.t === 'c' ? along((g.x[el.c.A] + g.x[el.c.B]) / 2, (g.y[el.c.A] + g.y[el.c.B]) / 2) : along(g.x[el.n], g.y[el.n]));
  const order = (sol) => {
    if (must && !sol.els.some((e) => e.c === must)) sol.els.push({ t: 'c', c: must }); // la côte choisie est toujours du parcours
    if (straight) { sol.els.sort((p, q) => alongOf(p) - alongOf(q)); return; }
    const a0 = sol.a0;
    const norm = (a) => { let d = (a - a0) * sol.dir; d %= 2 * Math.PI; return d < 0 ? d + 2 * Math.PI : d; };
    sol.els.sort((p, q) => norm(angleOf(p)) - norm(angleOf(q)));
  };

  const evaluate = (sol) => {
    router.resetUsage();
    const path = [];
    let cur = s;
    const add = (seg) => { for (const t of seg) path.push(t); router.markUsed(seg); };
    for (const el of sol.els) {
      const tgt = el.t === 'w' ? el.n : el.c.A;
      const leg = router.leg(cur, tgt, sol.beta);
      if (!leg) return null;
      add(leg);
      if (el.t === 'c') {
        const up = climbPath(el.c);
        add(up);
        // Circuit de côtes : chaque côte est répétée N fois (descente + remontée)
        for (let r = 1; r < (circuitReps || 1); r++) { add(reversePath(up)); add(up); }
        cur = el.c.B;
      } else cur = tgt;
    }
    const back = router.leg(cur, end, sol.beta);
    if (!back) return null;
    add(back);
    const st = router.stats(path);
    const upPerKm = st.up / Math.max(st.L / 1000, 0.1);
    // On optimise la « qualité » des montées (les mini-bosses ne rapportent rien).
    const q = st.quality - 1.5 * st.excess - (st.climbsOver !== undefined ? 1.5 * st.extraQ + 20 * st.climbsOver : 0);
    // Aller-retour : 15 points chacun + 0,15 par mètre (une impasse de 200 m gravie pour quelques
    // mètres de D+ n'en vaut plus la peine).
    // Repasser au même endroit : 0,5 point par mètre, plus que ce qu'une côte peut rapporter. Avec un
    // objectif de D+ (jusqu'à 12 points par mètre manquant), 15 points au-delà du toléré : l'option est
    // une règle, elle passe avant l'objectif (voir aussi `miss`, plus bas).
    const zigzag = (st.uturns !== undefined ? 15 * st.uturns + 0.15 * st.spur : 0) + 0.5 * (st.dup || 0) + (goalUp ? 15 * Math.max(0, (st.dup || 0) - DUP_OK) : 0);
    let score;
    if (goalUp) {
      // Part du D+ venant de vraies montées : les « dents de scie » restent pénalisées.
      const shape = Math.min(1, Math.max(0, q / Math.max(st.up, 1)));
      score = goalUp.target * (0.6 + 0.4 * shape) * (1 - wOverlap * st.overlap) * (1 - wStreet * st.revisit)
        - goalPenalty(goalUp, st.up, st.L) - zigzag - distPenalty(st.L, dmin, dmax, upPerKm);
    } else score = (q - zigzag) * (1 - wOverlap * st.overlap) * (1 - wStreet * st.revisit) - distPenalty(st.L, dmin, dmax, upPerKm);
    return { path, ...st, score };
  };

  const randomWaypoints = (k, scale) => {
    if (straight) {
      // De part et d'autre de l'axe, tantôt en haut, tantôt en bas.
      const els = [], side = rand() < 0.5 ? 1 : -1;
      let role = rand() < 0.5 ? 'high' : 'low';
      for (let i = 1; i <= k; i++) {
        const u = (i - 0.5 + (rand() - 0.5) * 0.8) / k, h = side * (rand() < 0.3 ? -1 : 1) * bulge * scale * Math.sin(Math.PI * Math.min(0.9, Math.max(0.1, u)));
        const n = snap(sx + vx * u - (vy / D) * h, sy + vy * u + (vx / D) * h, role, Math.max(150, 0.3 * bulge));
        if (n >= 0 && n !== s && n !== end) els.push({ t: 'w', n, role });
        role = role === 'high' ? 'low' : 'high';
      }
      return els;
    }
    const theta = rand() * 2 * Math.PI;
    const r = r0 * scale;
    const cx = sx + r * Math.cos(theta), cy = sy + r * Math.sin(theta);
    const els = [];
    let role = rand() < 0.5 ? 'high' : 'low';
    for (let i = 1; i <= k; i++) {
      const phi = theta + Math.PI + (2 * Math.PI * i) / (k + 1);
      const n = snap(cx + r * Math.cos(phi), cy + r * Math.sin(phi), role, Math.max(150, 0.4 * r));
      if (n >= 0 && n !== s) els.push({ t: 'w', n, role });
      role = role === 'high' ? 'low' : 'high';
    }
    return els;
  };

  const pickClimb = () => cands[Math.floor(Math.pow(rand(), 2) * cands.length)];

  const newSolution = () => {
    const sol = { els: [], beta: 1 + Math.floor(rand() * 3), dir: rand() < 0.5 ? 1 : -1, a0: rand() * 2 * Math.PI };
    if (circuitReps) {
      const k = 1 + Math.floor(rand() * Math.min(3, cands.length));
      const set = new Set();
      while (set.size < k) set.add(pickClimb());
      for (const c of set) sol.els.push({ t: 'c', c });
      order(sol);
      return sol;
    }
    const kind = rand();
    if (cands.length && kind < 0.65) {
      const k = 1 + Math.floor(rand() * Math.min(3, cands.length));
      const set = new Set();
      while (set.size < k) set.add(pickClimb());
      for (const c of set) sol.els.push({ t: 'c', c });
      if (rand() < 0.5) sol.els.push(...randomWaypoints(1, 0.8 + rand() * 0.6));
    } else {
      sol.els = randomWaypoints(2 + Math.floor(rand() * 2), 0.75 + rand() * 0.7);
      if (cands.length && rand() < 0.4) sol.els.push({ t: 'c', c: pickClimb() });
    }
    if (!sol.els.length) sol.els = randomWaypoints(2, 1);
    order(sol);
    return sol;
  };

  const clone = (sol) => ({ ...sol, els: sol.els.slice() });

  const mutate = (base, res) => {
    const sol = clone(base);
    const L = res.L;
    const tooLong = goalUp ? res.up > goalUp.hi : L > dmax, tooShort = goalUp ? res.up < goalUp.lo : L < dmin;
    const r = rand();
    if (circuitReps) {
      // Circuit de côtes : on ajoute, retire ou remplace des côtes
      if (tooLong && sol.els.length > 1) sol.els.splice(Math.floor(rand() * sol.els.length), 1);
      else if (tooShort || r < 0.2) sol.els.push({ t: 'c', c: pickClimb() });
      else if (r < 0.65) sol.els[Math.floor(rand() * sol.els.length)] = { t: 'c', c: pickClimb() };
      else if (r < 0.8 && sol.els.length > 1) sol.els.splice(Math.floor(rand() * sol.els.length), 1);
      else if (r < 0.9) sol.beta = Math.floor(rand() * BETAS.length);
      else sol.dir = -sol.dir;
      const seen = new Set();
      sol.els = sol.els.filter((e) => !seen.has(e.c.slot) && seen.add(e.c.slot));
      if (!sol.els.length) sol.els.push({ t: 'c', c: pickClimb() });
      order(sol);
      return sol;
    }
    if (res.dup > DUP_OK && sol.els.length > 1 && rand() < 0.6) {
      // Le parcours se marche dessus : on allège avant tout autre réglage.
      const k = Math.floor(rand() * sol.els.length);
      if (rand() < 0.6) sol.els.splice(k, 1); else sol.els[k] = { t: 'c', c: pickClimb() };
      order(sol);
      return sol;
    }
    const wps = sol.els.map((e, i) => [e, i]).filter(([e]) => e.t === 'w');
    if ((tooLong || tooShort) && wps.length && r < 0.6) {
      // Mise à l'échelle des points de passage libres
      const ratio = goalUp ? goalUp.target / Math.max(res.up, 1) : target / L;
      const f = Math.min(1.6, Math.max(0.6, Math.pow(ratio, 0.9) * (0.9 + rand() * 0.2)));
      for (const [e, i] of wps) {
        const u = straight ? along(g.x[e.n], g.y[e.n]) : 0, bx = sx + vx * u, by = sy + vy * u; // on s'écarte de l'axe, ou du départ
        const nx = bx + (g.x[e.n] - bx) * f, ny = by + (g.y[e.n] - by) * f;
        const n = snap(nx, ny, e.role, Math.max(120, 0.25 * r0));
        if (n >= 0) sol.els[i] = { ...e, n };
      }
    } else if (tooLong && sol.els.length > 1 && r < 0.85) {
      sol.els.splice(Math.floor(rand() * sol.els.length), 1);
    } else if (tooShort && r < 0.85) {
      if (cands.length && rand() < 0.6) sol.els.push({ t: 'c', c: pickClimb() });
      else sol.els.push(...randomWaypoints(1, 1 + rand() * 0.5));
    } else {
      const op = rand();
      if (op < 0.35 && wps.length) {
        const [e, i] = wps[Math.floor(rand() * wps.length)];
        const ang = rand() * 2 * Math.PI, d = r0 * (0.15 + rand() * 0.35);
        const n = snap(g.x[e.n] + d * Math.cos(ang), g.y[e.n] + d * Math.sin(ang), e.role, Math.max(120, 0.2 * r0));
        if (n >= 0) sol.els[i] = { ...e, n };
      } else if (op < 0.55 && cands.length) {
        // Remplacer / ajouter une montée
        const ci = sol.els.findIndex((e) => e.t === 'c');
        if (ci >= 0 && rand() < 0.6) sol.els[ci] = { t: 'c', c: pickClimb() };
        else sol.els.push({ t: 'c', c: pickClimb() });
      } else if (op < 0.7 && sol.els.length > 1) {
        sol.els.splice(Math.floor(rand() * sol.els.length), 1);
      } else if (op < 0.85) {
        sol.beta = Math.floor(rand() * BETAS.length);
      } else {
        sol.dir = -sol.dir;
      }
    }
    // Pas deux fois la même montée
    const seen = new Set();
    sol.els = sol.els.filter((e) => {
      const k = e.t === 'c' ? 'c' + e.c.slot : 'w' + e.n;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    if (!sol.els.length) sol.els = randomWaypoints(2, 1);
    order(sol);
    return sol;
  };

  const pool = []; // {sol, res}
  const POOL = 14;
  const insert = (sol, res) => {
    if (!res) return;
    // Niches : un tracé trop proche d'un autre déjà retenu le remplace seulement
    // s'il est meilleur. On garde ainsi des propositions variées.
    res.set = new Set(res.path.map(([e]) => e));
    for (let k = 0; k < pool.length; k++) {
      const o = pool[k].res.set;
      let inter = 0;
      for (const e of res.set) if (o.has(e)) inter++;
      if (inter / Math.min(res.set.size, o.size) > 0.6) {
        if (res.score > pool[k].res.score) pool[k] = { sol, res };
        pool.sort((a, b) => b.res.score - a.res.score);
        return;
      }
    }
    pool.push({ sol, res });
    pool.sort((a, b) => b.res.score - a.res.score);
    if (pool.length > POOL) pool.length = POOL;
  };

  let evals = 0, lastReport = 0;
  const initBudget = budgetMs * 0.3;
  let shown = [];
  const consider = (res) => {
    if (res && shown.length < 4 && (shown.length === 0 || Math.random() < 0.35)) shown.push(res);
  };
  const report = (force) => {
    if (!force && now() - lastReport < 110) return;
    lastReport = now();
    const best = pool[0]?.res;
    onProgress({
      phase: 'search', t: lastReport, evals, progress: Math.min(1, lastReport / budgetMs),
      best: best && { up: best.up, L: best.L, coords: pathCoords(g, best.path, s) },
      candidates: shown.map((r) => ({ up: r.up, L: r.L, coords: pathCoords(g, r.path, s) })),
    });
    shown = [];
  };
  while (now() < initBudget || evals < 8) {
    const sol = newSolution();
    let res = evaluate(sol); evals++;
    consider(res);
    // Réparation rapide de la distance
    let cur = sol;
    for (let k = 0; k < 3 && res && outOfRange(res); k++) {
      const m = mutate(cur, res);
      const r2 = evaluate(m); evals++;
      if (r2 && r2.score > res.score) { cur = m; res = r2; }
    }
    insert(cur, res);
    report();
    if (evals > 400) break;
  }
  while (now() < budgetMs && pool.length) {
    // Tournoi biaisé vers les meilleurs
    const i = Math.floor(Math.pow(rand(), 2) * pool.length);
    const { sol, res } = pool[i];
    const m = mutate(sol, res);
    const r2 = evaluate(m); evals++;
    consider(r2);
    if (r2 && (pool.length < POOL || r2.score > pool[pool.length - 1].res.score)) insert(m, r2);
    report();
  }
  report(true);

  // Résultats variés : on écarte les tracés trop semblables.
  // Ceux qui respectent la plage et le nombre de montées demandés passent toujours avant les autres.
  const miss = (r) => (r.dup > DUP_OK ? 4 : 0) + (outOfRange(r) ? 2 : 0) + (r.climbsOver > 0 ? 1 : 0);
  pool.sort((a, b) => miss(a.res) - miss(b.res) || b.res.score - a.res.score);
  const out = [];
  for (const { sol, res } of pool) {
    const set = new Set(res.path.map(([e]) => e));
    const similar = out.some((o) => {
      let inter = 0;
      for (const e of set) if (o.set.has(e)) inter++;
      return inter / Math.min(set.size, o.set.size) > 0.6;
    });
    if (similar) continue;
    out.push({ set, res, sol });
    if (out.length >= 3) break;
  }
  return out.map(({ res, sol }) => ({
    path: res.path, kind: circuitReps ? 'circuit' : 'loop', score: res.score, overlap: res.overlap, dup: res.dup,
    revisit: res.revisit, evals,
    circuit: circuitReps ? sol.els.map((e) => ({
      length: e.c.len, gain: e.c.gain, grade: e.c.grade, reps: circuitReps,
      top: [g.lat[e.c.B], g.lon[e.c.B]], name: nameOf(g, climbPath(e.c)),
    })) : undefined,
  }));
}

// --- Côtes du coin ---------------------------------------------------------------------

const kmText = (m) => (m / 1000).toFixed(1).replace('.', ',');

/** Rue qui occupe le plus de longueur dans un chemin, ou null. */
function nameOf(g, path) {
  const sum = new Map();
  for (const [e] of path) { const st = g.street[e]; if (st >= 0) sum.set(st, (sum.get(st) || 0) + g.len[e]); }
  let best = null, bestL = 0;
  for (const [st, l] of sum) if (l > bestL) { bestL = l; best = st; }
  return best === null ? null : g.streetNames[best];
}

/**
 * Prolonge une montée jusqu'à son vrai pied et son vrai sommet. findClimbs s'arrête au premier replat ;
 * ici un replat ou un petit creux se franchit, tant que la suite monte encore nettement.
 */
function extendClimb(g, router, c, edges) {
  const { climbOk } = router, WINDOW = 800;
  edges = edges.slice();
  const inside = new Set([c.A]);
  for (const [e, rev] of edges) inside.add(rev ? g.eu[e] : g.ev[e]);
  let { A, B, len } = c;
  const slope = Math.max(0.035, 0.3 * c.grade); // pente moyenne en dessous de laquelle la montée est finie
  // sens = 1 : du sommet vers le haut ; -1 : du pied vers le bas
  const grow = (sens) => {
    const from = sens > 0 ? B : A, e0 = g.elev[from], dip = Math.max(5, 0.06 * (g.elev[B] - g.elev[A]));
    const seen = new Map([[from, { d: 0, p: -1, u: -1 }]]), done = new Set(), heap = new Heap(256);
    heap.push(0, from);
    let best = -1, bestV = 3;
    while (heap.n) {
      const u = heap.pop();
      if (done.has(u)) continue;
      done.add(u);
      const { d } = seen.get(u), v = sens * (g.elev[u] - e0) - slope * d;
      if (v > bestV) { bestV = v; best = u; }
      if (d > WINDOW) continue; // un sentier de montagne peut dépasser la fenêtre d'un seul tronçon
      for (let p = g.adjStart[u]; p < g.adjStart[u + 1]; p++) {
        const e = g.adjEdge[p], to = g.adjTo[p], nd = d + g.len[e];
        if (!climbOk[e] || done.has(to) || inside.has(to)) continue;
        const against = (sens > 0) === !!g.adjRev[p] ? g.up[e] : g.down[e]; // ce que le tronçon redescend, dans le sens de la montée
        if (against > dip || sens * (g.elev[to] - e0) < -dip) continue;
        const old = seen.get(to);
        if (old && old.d <= nd) continue;
        seen.set(to, { d: nd, p, u });
        heap.push(nd, to);
      }
    }
    if (best < 0) return false;
    const add = [];
    for (let v = best; v !== from;) {
      const { p, u } = seen.get(v);
      add.push([g.adjEdge[p], sens > 0 ? g.adjRev[p] : g.adjRev[p] ^ 1]);
      len += g.len[g.adjEdge[p]]; inside.add(v); v = u;
    }
    if (sens > 0) { edges.push(...add.reverse()); B = best; } else { edges.unshift(...add); A = best; }
    return true;
  };
  while (grow(1));
  while (grow(-1));
  const gain = g.elev[B] - g.elev[A];
  return { slot: -1, A, B, len, gain, grade: gain / len, edges };
}

/**
 * Les plus belles montées autour d'un point, les plus marquées et les plus proches d'abord.
 * Chacune porte `nodes`, qui permet de la retrouver dans un autre graphe (voir climbFrom).
 */
export function listHills(g, { startLatLon, surface = 'mixed', avoidStairs = false, radius = 3000, count = 12 }) {
  const router = new Router(g, surface, { avoidStairs });
  const minComp = Math.min(g.mainSize, Math.max(200, g.mainSize * 0.2));
  const s = nearestNode(g, ...project(g, startLatLon), (i) => g.compSize[g.comp[i]] >= minComp);
  if (s < 0) return [];
  const tree = router.tree(s, radius * 2.5);
  const { climbs, path } = findClimbs(router, (i) => tree.len[i] <= radius * 1.6, { minGain: 15, minLen: 150, maxLen: 2200 });
  const away = (c) => Math.min(tree.len[c.A], tree.len[c.B]);
  const rank = (list) => { for (const c of list) c.value = (c.gain * Math.sqrt(c.grade)) / (1 + away(c) / 4000); return list.sort((a, b) => b.value - a.value); };
  // Les morceaux les plus marqués, prolongés en montées entières, puis classés de nouveau.
  const whole = rank(pickDistinct(rank(climbs).slice(0, 6000), path, g.M, 80, 0.15).map((c) => extendClimb(g, router, c, path(c))));
  // Variété : pas deux fois la même rue ni la même montée (trottoir et chaussée comptent pour une), et
  // trois côtes au plus par sommet. Les bouts de moins de 300 m ne servent qu'à remplir une liste trop courte.
  const out = [], names = new Set(), sets = [];
  const lenOf = (list) => list.reduce((l, [e]) => l + g.len[e], 0);
  for (const c of [...whole.filter((c) => c.len >= 300), ...whole.filter((c) => c.len < 300)]) {
    if (out.length >= (c.len < 300 ? Math.min(4, count) : count)) break;
    const name = nameOf(g, c.edges);
    if (name && names.has(name)) continue;
    if (out.filter((h) => Math.hypot(g.x[h.c.B] - g.x[c.B], g.y[h.c.B] - g.y[c.B]) < 350).length >= 3) continue;
    if (sets.some((t) => lenOf(c.edges.filter(([e]) => t.has(e))) > 0.3 * Math.min(c.len, t.len))) continue;
    const set = new Set();
    for (const [e] of c.edges) { set.add(e); for (let k = g.twinStart[e]; k < g.twinStart[e + 1]; k++) set.add(g.twins[k]); }
    set.len = c.len; sets.push(set);
    names.add(name);
    out.push({ c, name });
  }
  return out.map(({ c, name }) => {
    const p = c.edges, m = materialize(g, p, c.A), nodes = [g.lat[c.A], g.lon[c.A]];
    for (const [e, rev] of p) { const v = rev ? g.eu[e] : g.ev[e]; nodes.push(g.lat[v], g.lon[v]); }
    return { name, length: c.len, gain: c.gain, grade: c.grade, away: away(c), nodes, lat: m.lat, lon: m.lon, ele: m.ele, dist: m.dist };
  });
}

/** Retrouve une côte à partir de ses nœuds ; si le réseau a changé, le chemin est recalculé entre ses deux bouts. */
function climbFrom(g, router, nodes) {
  const at = (i) => nearestNode(g, ...project(g, [nodes[i * 2], nodes[i * 2 + 1]]), () => true);
  const n = nodes.length / 2, A = at(0), B = at(n - 1);
  let edges = [], cur = A;
  for (let i = 1; i < n && edges; i++) {
    const v = at(i);
    let best = -1;
    for (let p = g.adjStart[cur]; p < g.adjStart[cur + 1]; p++) if (g.adjTo[p] === v && (best < 0 || g.len[g.adjEdge[p]] < g.len[g.adjEdge[best]])) best = p;
    if (best < 0) edges = null; else { edges.push([g.adjEdge[best], g.adjRev[best]]); cur = v; }
  }
  edges ||= router.leg(A, B, BETAS.length - 1);
  const gain = g.elev[B] - g.elev[A];
  if (!edges?.length || gain < 5) throw new Error('Cette côte n’est plus dans la zone chargée. Choisis-la de nouveau.');
  const len = edges.reduce((l, [e]) => l + g.len[e], 0);
  return { slot: -1, A, B, len, gain, grade: gain / len, edges };
}
