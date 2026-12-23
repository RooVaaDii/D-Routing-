// Profil altimétrique en lames, comme le logo : chaque lame suit le terrain, en noir, ou en orange
// là où ça monte vraiment. Curseur synchronisé avec la carte ; le dessin complet est gardé en
// mémoire : suivre le doigt ne redessine que le curseur.

import { GLYPH } from './pois.js';

const PAD = { l: 0, r: 0, t: 38, b: 20 }, LANE = 17; // LANE : hauteur d'une ligne de repères sous le profil
const SLAB = 2.5, GAP = 1.5;   // largeur visée d'une lame et interstice (px)
export const CLIMB = 0.04; // pente à partir de laquelle une lame est orange

/** Pente lissée (fenêtre ±75 m) en chaque point du tracé. */
export function grades(route, half = 75) {
  const n = route.ele.length, out = new Float32Array(n);
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    while (route.dist[i] - route.dist[a] > half) a++;
    while (b < n - 1 && route.dist[b + 1] - route.dist[i] <= half) b++;
    const dd = route.dist[b] - route.dist[a];
    out[i] = dd > 5 ? (route.ele[b] - route.ele[a]) / dd : 0;
  }
  return out;
}

/**
 * Découpe un parcours en lames sur une largeur w ; le haut de chacune garde le vrai tracé du terrain.
 * Y(altitude) → ordonnée ; g : pentes déjà calculées. Renvoie [{ x0, x1, top: [[x, y], …], climb }].
 */
export function cut(r, w, { slab, gap, Y, g = grades(r) }) {
  const D = r.distance || 1, n = Math.max(1, Math.round((w + gap) / (slab + gap))), step = (w + gap) / n, out = [];
  const at = (d, i) => { const f = Math.min(1, Math.max(0, (d - r.dist[i]) / (r.dist[i + 1] - r.dist[i] || 1))); return r.ele[i] + (r.ele[i + 1] - r.ele[i]) * f; };
  for (let k = 0, i = 0; k < n; k++) {
    const x0 = k * step, x1 = x0 + step - gap, d0 = (x0 / w) * D, d1 = (x1 / w) * D;
    while (i < r.dist.length - 2 && r.dist[i + 1] < d0) i++;
    const top = [[x0, Y(at(d0, i))]];
    let sum = 0, m = 0;
    while (i < r.dist.length - 2 && r.dist[i + 1] < d1) { i++; top.push([(r.dist[i] / D) * w, Y(r.ele[i])]); sum += g[i]; m++; }
    top.push([x1, Y(at(d1, i))]);
    out.push({ x0, x1, top, climb: (m ? sum / m : g[i]) >= CLIMB });
  }
  return out;
}

export class Profile {
  constructor(canvas, colors) { this.canvas = canvas; this.c = colors; this.full = document.createElement('canvas'); this.route = null; this.marks = []; this.lanes = []; }

  setRoute(route) { this.route = route; this.g = grades(route); this._paint(); }
  /** Repères le long du parcours, une ligne par type affiché ; le canevas grandit d'autant. */
  setMarks(marks) {
    this.marks = marks;
    this.lanes = ['water', 'wc'].filter((t) => marks.some((m) => m.type === t));
    this.canvas.style.setProperty('--lanes', `${this.lanes.length * LANE}px`);
    this._paint();
  }

  /** Prépare le dessin complet (tracé ou taille d'écran changés). */
  _paint() {
    const { canvas, full, route: r, c } = this;
    const dpr = Math.min(3, window.devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
    if (!r || !w) return;
    for (const k of [canvas, full]) { k.width = Math.round(w * dpr); k.height = Math.round(h * dpr); }
    Object.assign(this, { w, h, dpr });
    const x = full.getContext('2d');
    x.scale(dpr, dpr);
    const D = r.distance || 1, span = Math.max(r.maxEle - r.minEle, 20);
    // Petit format (panneau réduit) : juste les lames et les kilomètres.
    const small = this.small = h < 120, lanes = small ? [] : this.lanes, padT = small ? 24 : PAD.t;
    const lo = r.minEle - span * 0.06, hi = lo + span * 1.12, base = h - PAD.b - lanes.length * LANE;
    const X = this.X = (d) => PAD.l + (d / D) * (w - PAD.l - PAD.r);
    const Y = this.Y = (e) => padT + (1 - (e - lo) / (hi - lo)) * (base - padT);

    x.font = '500 11px Archivo, system-ui, sans-serif'; x.fillStyle = c.sub;
    const stepD = niceStep(D / 5000) * 1000;
    x.textAlign = 'center';
    for (let d = stepD; X(d) < w - 18; d += stepD) x.fillText(`${+(d / 1000).toFixed(1)} km`.replace('.', ','), X(d), h - 4);

    this.slabs = cut(r, w, { slab: SLAB, gap: GAP, Y, g: this.g });
    lanes.forEach((type, k) => {
      const y = base + 4 + k * LANE, path = new Path2D(GLYPH[type]);
      let free = -Infinity;
      for (const m of this.marks) {
        if (m.type !== type) continue;
        const cx = Math.min(w - 7, Math.max(7, X(m.at)));
        x.fillStyle = c.ink;
        // Dessin quand il y a la place, trait sinon : on voit quand même qu'il y en a un.
        if (cx - free >= 15) { x.save(); x.translate(cx - 6.5, y); x.scale(13 / 16, 13 / 16); x.fill(path); x.restore(); free = cx; }
        else if (cx - free >= 9) x.fillRect(cx - 0.75, y + 4, 1.5, 6);
      }
    });
    this.base = base;
    for (const s of this.slabs) this._slab(x, s, 1);
    // Altitude des sommets marquants (trois au plus, bien séparés).
    const height = (s) => base - Math.min(...s.top.map((p) => p[1])), peaks = [];
    for (const s of [...this.slabs].sort((a, b) => height(b) - height(a))) {
      if (small || peaks.length === 3 || height(s) < (base - PAD.t) * 0.45) break;
      if (peaks.every((p) => Math.abs(p.x0 - s.x0) > 64)) peaks.push(s);
    }
    x.font = '700 11px Archivo, system-ui, sans-serif'; x.fillStyle = c.ink;
    for (const s of peaks) {
      const mid = (s.x0 + s.x1) / 2, e = Math.max(...s.top.map((p) => lo + (1 - (p[1] - PAD.t) / (base - PAD.t)) * (hi - lo)));
      x.fillText(`${Math.round(e)} m`, Math.min(Math.max(mid, 16), w - 16), base - height(s) - 5);
    }
  }

  /** Une lame, à la part k de sa hauteur. */
  _slab(x, { x0, x1, top, climb }, k) {
    const { base, c } = this;
    x.fillStyle = climb ? c.accent : c.ink;
    x.beginPath(); x.moveTo(x0, base);
    for (const [px, py] of top) x.lineTo(px, base - (base - py) * k);
    x.lineTo(x1, base); x.fill();
  }

  /** Affiche le profil : part dévoilée (0 → 1) et point survolé éventuel. */
  draw({ reveal = 1, at = -1 } = {}) {
    this.last = { reveal, at };
    const { canvas, route: r, c } = this;
    if (!r) return;
    if (canvas.clientWidth !== this.w || canvas.clientHeight !== this.h) this._paint();
    if (!this.w) return;
    const x = canvas.getContext('2d'), { dpr, w, h } = this;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, canvas.width, canvas.height);
    if (reveal >= 1) x.drawImage(this.full, 0, 0);
    else {
      // Les lames sortent du sol l'une après l'autre, du départ à l'arrivée.
      x.scale(dpr, dpr);
      this.slabs.forEach((s, i, all) => {
        const k = Math.min(1, Math.max(0, (reveal * 1.25 - i / all.length) / 0.25));
        if (k > 0) this._slab(x, s, 1 - (1 - k) ** 3);
      });
      x.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (at < 0) {
      if (reveal >= 1 && !this.small && this.slabs.some((s) => s.climb)) {
        x.scale(dpr, dpr);
        x.font = '500 11px Archivo, system-ui, sans-serif'; x.textAlign = 'left';
        x.fillStyle = c.accent; x.fillRect(0, 4, 5, 10); x.fillStyle = c.sub; x.fillText(`Ça monte à plus de ${CLIMB * 100} %`, 11, 13);
      }
      return;
    }
    x.scale(dpr, dpr);
    const px = this.X(r.dist[at]), py = this.Y(r.ele[at]);
    // Ce qui reste à courir s'estompe ; une barre franche marque l'endroit.
    x.globalAlpha = 0.72; x.fillStyle = c.bg; x.fillRect(px, 20, w - px, h - PAD.b - 20); x.globalAlpha = 1;
    x.fillStyle = c.bg; x.fillRect(px - 3.5, 20, 7, this.base - 20);
    x.fillStyle = this.g[at] >= CLIMB ? c.accent : c.ink; x.fillRect(px - 1.5, 20, 3, this.base - 20); x.fillRect(px - 5, py - 1.5, 10, 3);
    const label = `${(r.dist[at] / 1000).toFixed(1).replace('.', ',')} km   ${Math.round(r.ele[at])} m   ${(this.g[at] * 100).toFixed(0)} %`;
    x.font = '600 12px Archivo, system-ui, sans-serif'; x.textAlign = 'left';
    const tw = x.measureText(label).width + 16, lx = Math.min(Math.max(px - tw / 2, 0), w - tw);
    x.fillStyle = c.ink; x.beginPath(); x.moveTo(lx + 6, 0); x.lineTo(lx + tw, 0); x.lineTo(lx + tw, 20); x.lineTo(lx, 20); x.lineTo(lx, 9); x.fill();
    x.fillStyle = c.bg; x.fillText(label, lx + 8, 14.5);
  }

  /** Index du point du tracé sous une abscisse (px). */
  indexAt(px) {
    const { dist } = this.route, d = ((px - PAD.l) / (this.w - PAD.l - PAD.r)) * this.route.distance;
    let lo = 0, hi = dist.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (dist[m] < d) lo = m; else hi = m; }
    return Math.abs(dist[lo] - d) < Math.abs(dist[hi] - d) ? lo : hi;
  }
}

function niceStep(x) {
  const p = 10 ** Math.floor(Math.log10(Math.max(x, 1e-9))), f = x / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
