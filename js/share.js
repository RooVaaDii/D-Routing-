// Partage : un lien qui contient tout le parcours (aucun serveur), et une affiche à envoyer.
import { fmtInt, fmtKm } from './util.js';
import { haversine, localFrame } from './geo.js';
import { cut } from './profile.js';

// --- Lien ----------------------------------------------------------------------------------------
// Tracé simplifié à 3 m près et altitudes tous les ~40 m, en écarts successifs sur peu d'octets,
// puis base64 adaptée aux adresses. Une sortie de 12 km tient en 1 à 2 Ko.

const KINDS = ['loop', 'repeat', 'circuit'], VERSION = 1;

class Writer {
  constructor() { this.b = []; }
  u(v) { v = Math.max(0, Math.round(v)); while (v > 127) { this.b.push((v % 128) | 128); v = Math.floor(v / 128); } this.b.push(v); return this; }
  s(v) { v = Math.round(v); return this.u(v < 0 ? -v * 2 - 1 : v * 2); }
}
class Reader {
  constructor(b) { this.b = b; this.i = 0; }
  u() { let v = 0, k = 1, c; do { if (this.i >= this.b.length) throw new Error('lien incomplet'); c = this.b[this.i++]; v += (c & 127) * k; k *= 128; } while (c > 127); return v; }
  s() { const v = this.u(); return v % 2 ? -(v + 1) / 2 : v / 2; }
}

/** Indices des points utiles (Douglas-Peucker). */
function simplify(r, tol = 3) {
  const kx = 111195 * Math.cos(r.lat[0] * Math.PI / 180), n = r.lat.length;
  const X = (i) => r.lon[i] * kx, Y = (i) => r.lat[i] * 111195, keep = new Uint8Array(n);
  // Points d'ancrage réguliers : un aller-retour revient au même endroit, un seul segment ne suffirait pas.
  const stack = [];
  for (let i = 0; i < n - 1; i += 40) { const j = Math.min(n - 1, i + 40); keep[i] = keep[j] = 1; stack.push([i, j]); }
  while (stack.length) {
    const [a, b] = stack.pop(), dx = X(b) - X(a), dy = Y(b) - Y(a), L = dx * dx + dy * dy;
    let far = tol, k = -1;
    for (let i = a + 1; i < b; i++) {
      const t = L ? Math.min(1, Math.max(0, ((X(i) - X(a)) * dx + (Y(i) - Y(a)) * dy) / L)) : 0;
      const d = Math.hypot(X(i) - X(a) - t * dx, Y(i) - Y(a) - t * dy);
      if (d > far) { far = d; k = i; }
    }
    if (k >= 0) { keep[k] = 1; stack.push([a, k], [k, b]); }
  }
  return [...keep.keys()].filter((i) => keep[i]);
}

export function encodeRoute(r) {
  const w = new Writer(), E5 = 1e5;
  w.u(VERSION).u(KINDS.indexOf(r.kind)).u(r.distance).u(r.up).u(r.down).u(r.bigClimbs || 0).u((r.overlap || 0) * 100);
  const hills = r.kind === 'repeat' ? [r.climb] : r.circuit || [];
  w.u(hills.length);
  for (const c of hills) w.u(c.reps).u(c.length).u(c.gain * 10).u(c.grade * 1000).u(c.approach || 0).u(c.exit || 0).s(c.top[0] * E5).s(c.top[1] * E5);
  let la = 0, lo = 0;
  const pts = simplify(r);
  w.u(pts.length);
  for (const i of pts) { const a = Math.round(r.lat[i] * E5), o = Math.round(r.lon[i] * E5); w.s(a - la).s(o - lo); la = a; lo = o; }
  const n = Math.min(600, Math.max(20, Math.round(r.distance / 40)));
  w.u(n);
  for (let k = 0, i = 0, prev = 0; k <= n; k++) {
    const d = (k / n) * r.distance;
    while (i < r.dist.length - 2 && r.dist[i + 1] < d) i++;
    const f = Math.min(1, Math.max(0, (d - r.dist[i]) / (r.dist[i + 1] - r.dist[i] || 1)));
    const e = Math.round((r.ele[i] + (r.ele[i + 1] - r.ele[i]) * f) * 2);
    w.s(e - prev); prev = e;
  }
  return btoa(String.fromCharCode(...w.b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeRoute(text) {
  const rd = new Reader(Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))), E5 = 1e5;
  if (rd.u() !== VERSION) throw new Error('version de lien inconnue');
  const r = { kind: KINDS[rd.u()], distance: rd.u(), up: rd.u(), down: rd.u(), bigClimbs: rd.u(), overlap: rd.u() / 100 };
  const hills = Array.from({ length: Math.min(60, rd.u()) }, () => ({ reps: rd.u(), length: rd.u(), gain: rd.u() / 10, grade: rd.u() / 1000, approach: rd.u(), exit: rd.u(), top: [rd.s() / E5, rd.s() / E5] }));
  if (r.kind === 'repeat') r.climb = hills[0]; else if (r.kind === 'circuit') r.circuit = hills;
  const n = rd.u(), P = [];
  if (!r.kind || n < 2 || n > 50000) throw new Error('lien illisible');
  for (let i = 0, la = 0, lo = 0; i < n; i++) { la += rd.s(); lo += rd.s(); P.push([la / E5, lo / E5]); }
  if (P.some(([a, o]) => Math.abs(a) > 85 || Math.abs(o) > 180)) throw new Error('lien illisible');
  const m = rd.u(), E = [];
  for (let k = 0, e = 0; k <= m; k++) { e += rd.s(); E.push(e / 2); }
  // Un point tous les 15 m au plus, comme un parcours calculé ici.
  const lat = [P[0][0]], lon = [P[0][1]], dist = [0];
  for (let i = 1; i < n; i++) {
    const d = haversine(...P[i - 1], ...P[i]), s = Math.max(1, Math.ceil(d / 15)), from = dist[dist.length - 1];
    for (let k = 1; k <= s; k++) { lat.push(P[i - 1][0] + ((P[i][0] - P[i - 1][0]) * k) / s); lon.push(P[i - 1][1] + ((P[i][1] - P[i - 1][1]) * k) / s); dist.push(from + (d * k) / s); }
  }
  const stretch = r.distance / (dist[dist.length - 1] || 1);
  const ele = dist.map((d, i) => { dist[i] = d * stretch; const x = Math.min(m, (dist[i] / r.distance) * m), k = Math.min(m - 1, Math.floor(x)); return E[k] + (E[k + 1] - E[k]) * (x - k); });
  return { ...r, lat, lon, dist, ele, minEle: Math.min(...E), maxEle: Math.max(...E) };
}

export const shareUrl = (r) => `${location.origin}${location.pathname}#p=${encodeRoute(r)}`;
/** Parcours contenu dans l'adresse de la page, ou null. */
export function sharedRoute(hash = location.hash) {
  const m = /^#p=([\w-]+)$/.exec(hash);
  if (!m) return null;
  try { return decodeRoute(m[1]); } catch { return null; }
}

// --- Affiche -----------------------------------------------------------------------------------------

/** Dessine l'affiche (1080 × 1350). relief + frame : courbes de niveau de la zone, si elles sont chargées. */
export async function poster(r, colors, { relief, frame } = {}) {
  await Promise.all(['850 100px Anybody', '800 40px Archivo', '500 30px Archivo'].map((f) => document.fonts.load(f).catch(() => {})));
  const W = 1080, H = 1350, M = 64, mapH = 800, cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const x = cv.getContext('2d');
  x.fillStyle = '#F4F4F2'; x.fillRect(0, 0, W, H);

  // Tracé centré dans la partie haute.
  const f = frame || localFrame([r.lat[0], r.lon[0]]), px = Array.from(r.lon, f.x), py = Array.from(r.lat, f.y);
  const minX = Math.min(...px), maxX = Math.max(...px), minY = Math.min(...py), maxY = Math.max(...py);
  const k = Math.min((W - 2 * M - 40) / Math.max(1, maxX - minX), (mapH - 2 * M - 30) / Math.max(1, maxY - minY), 1.2);
  const ox = W / 2 - ((minX + maxX) / 2) * k, oy = mapH / 2 + 10 - ((minY + maxY) / 2) * k;
  if (relief && frame) contours(x, relief, k, ox, oy, W, mapH, colors.ink);
  const line = (w, c) => { x.beginPath(); px.forEach((v, i) => x.lineTo(v * k + ox, py[i] * k + oy)); x.strokeStyle = c; x.lineWidth = w; x.lineJoin = x.lineCap = 'round'; x.stroke(); };
  line(20, '#F4F4F2'); line(10, colors.accent);
  const square = (i, hollow) => {
    const a = px[i] * k + ox, b = py[i] * k + oy;
    x.fillStyle = '#fff'; x.fillRect(a - 19, b - 19, 38, 38); x.fillStyle = colors.ink; x.fillRect(a - 13, b - 13, 26, 26);
    if (hollow) { x.fillStyle = '#fff'; x.fillRect(a - 6, b - 6, 12, 12); }
  };
  const lastI = px.length - 1;
  if (Math.hypot(px[lastI] - px[0], py[lastI] - py[0]) > 60) square(lastI, true);
  square(0);

  // Chiffres et profil.
  x.fillStyle = '#fff'; x.fillRect(0, mapH, W, H - mapH);
  const num = (t, X, Y, size, color, align) => { x.textAlign = align; x.fillStyle = color; x.font = `850 ${size}px Anybody, Archivo, sans-serif`; x.fontStretch = 'expanded'; x.letterSpacing = `${-size * 0.02}px`; x.fillText(t, X, Y); const w = x.measureText(t).width; x.letterSpacing = '0px'; return w; };
  const unit = (t, X, Y, align) => { x.textAlign = align; x.fillStyle = colors.sub; x.font = '600 30px Archivo, sans-serif'; x.fillText(t, X, Y); return x.measureText(t).width; };
  const base = mapH + 158;
  unit('m de D+', M + num(`+${fmtInt(r.up)}`, M - 4, base, r.up >= 1000 ? 104 : 128, colors.accent, 'left') + 10, base, 'left');
  num(fmtKm(r.distance), W - M - unit('km', W - M, base, 'right') - 12, base, 68, colors.ink, 'right');
  const top = mapH + 214, foot = H - 128, lo = r.minEle - Math.max(r.maxEle - r.minEle, 20) * 0.06, span = Math.max(r.maxEle - r.minEle, 20) * 1.08;
  x.save(); x.translate(M, 0);
  for (const s of cut(r, W - 2 * M, { slab: 7, gap: 4, Y: (e) => foot - ((e - lo) / span) * (foot - top) })) {
    x.fillStyle = s.climb ? colors.accent : colors.ink;
    x.beginPath(); x.moveTo(s.x0, foot); for (const p of s.top) x.lineTo(...p); x.lineTo(s.x1, foot); x.fill();
  }
  x.restore();

  // Logo, repris de la page.
  let lx = M;
  for (const [svg, h] of [[document.querySelector('.wordmark svg:first-child'), 56], [document.querySelector('.wordmark svg:last-child'), 44]]) {
    const [bx, by, bw, bh] = svg.getAttribute('viewBox').split(' ').map(Number), s = h / bh;
    x.save(); x.translate(lx, H - 44 - h); x.scale(s, s); x.translate(-bx, -by);
    x.fillStyle = colors.ink; x.fill(new Path2D(svg.querySelector('path').getAttribute('d'))); x.restore();
    lx += bw * s + 16;
  }
  x.textAlign = 'right'; x.fillStyle = colors.sub; x.font = '500 22px Archivo, sans-serif'; x.fillText('© OpenStreetMap, relief IGN et Terrain Tiles', W - M, H - 46);
  return cv;
}

/** Courbes de niveau de la grille de relief (cases traversées, interpolation linéaire). */
function contours(x, { data, w, h, x: gx, y: gy, sw, sh }, k, ox, oy, W, H, ink) {
  const cw = sw / w, ch = sh / h, X = (i) => (gx + (i + 0.5) * cw) * k + ox, Y = (j) => (gy + (j + 0.5) * ch) * k + oy;
  const i0 = Math.max(0, Math.floor((-ox / k - gx) / cw) - 1), i1 = Math.min(w - 2, Math.ceil(((W - ox) / k - gx) / cw));
  const j0 = Math.max(0, Math.floor((-oy / k - gy) / ch) - 1), j1 = Math.min(h - 2, Math.ceil(((H - oy) / k - gy) / ch));
  let lo = Infinity, hi = -Infinity;
  for (let j = j0; j <= j1; j += 3) for (let i = i0; i <= i1; i += 3) { const v = data[j * w + i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  const step = [2, 3, 5, 10, 20, 25, 50, 100].find((s) => (hi - lo) / s <= 26) || 200, fine = new Path2D(), bold = new Path2D();
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const a = data[j * w + i], b = data[j * w + i + 1], c = data[(j + 1) * w + i + 1], d = data[(j + 1) * w + i];
    const mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
    for (let n = Math.ceil(mn / step); n * step < mx; n++) {
      const L = n * step, p = [], t = (u, v) => (L - u) / (v - u);
      if (a < L !== b < L) p.push([X(i + t(a, b)), Y(j)]);
      if (b < L !== c < L) p.push([X(i + 1), Y(j + t(b, c))]);
      if (d < L !== c < L) p.push([X(i + t(d, c)), Y(j + 1)]);
      if (a < L !== d < L) p.push([X(i), Y(j + t(a, d))]);
      const path = n % 5 ? fine : bold;
      for (let q = 0; q + 1 < p.length; q += 2) { path.moveTo(...p[q]); path.lineTo(...p[q + 1]); }
    }
  }
  x.strokeStyle = ink; x.globalAlpha = 0.2; x.lineWidth = 1.6; x.stroke(fine); x.globalAlpha = 0.36; x.lineWidth = 2.4; x.stroke(bold); x.globalAlpha = 1;
}
