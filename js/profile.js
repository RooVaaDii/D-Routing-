// Profil altimétrique : aire grise, montées en orange (d'autant plus vif que c'est raide), et
// curseur synchronisé avec la carte. Le dessin complet est gardé en mémoire : suivre le doigt ne
// redessine que le curseur.

const PAD = { l: 30, r: 6, t: 24, b: 18 };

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

export class Profile {
  constructor(canvas, colors) { this.canvas = canvas; this.c = colors; this.full = document.createElement('canvas'); this.route = null; }

  setRoute(route) { this.route = route; this.g = grades(route); this._paint(); }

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
    const lo = r.minEle - span * 0.06, hi = lo + span * 1.12, base = h - PAD.b;
    const X = this.X = (d) => PAD.l + (d / D) * (w - PAD.l - PAD.r);
    const Y = this.Y = (e) => PAD.t + (1 - (e - lo) / (hi - lo)) * (base - PAD.t);

    x.font = '500 11px Archivo, system-ui, sans-serif'; x.fillStyle = c.sub; x.strokeStyle = c.rule; x.lineWidth = 1;
    const stepE = niceStep((hi - lo) / 3);
    for (let e = Math.ceil(lo / stepE) * stepE; e <= hi; e += stepE) {
      const y = Math.round(Y(e)) + 0.5;
      x.beginPath(); x.moveTo(PAD.l, y); x.lineTo(w - PAD.r, y); x.stroke();
      x.fillText(String(Math.round(e)), 0, y + 4);
    }
    const stepD = niceStep(D / 5000) * 1000;
    x.textAlign = 'center';
    for (let d = stepD; X(d) < w - 18; d += stepD) x.fillText(`${+(d / 1000).toFixed(1)} km`.replace('.', ','), X(d), h - 3);

    // Une colonne par pixel : léger même pour un tracé de plusieurs milliers de points.
    const px = 1 / dpr;
    for (let i = 0, sx = PAD.l; sx < w - PAD.r; sx += px) {
      const d = ((sx - PAD.l) / (w - PAD.l - PAD.r)) * D;
      while (i < r.dist.length - 2 && r.dist[i + 1] < d) i++;
      const f = Math.min(1, Math.max(0, (d - r.dist[i]) / (r.dist[i + 1] - r.dist[i] || 1)));
      const y = Y(r.ele[i] + (r.ele[i + 1] - r.ele[i]) * f), steep = Math.min(1, Math.max(0, (this.g[i] - 0.02) / 0.1));
      x.globalAlpha = 1; x.fillStyle = '#E8E8EB'; x.fillRect(sx, y, px, base - y);
      if (steep > 0) { x.globalAlpha = 0.18 + 0.72 * steep; x.fillStyle = c.accent; x.fillRect(sx, y, px, base - y); }
    }
    x.globalAlpha = 1;
    x.beginPath();
    for (let i = 0; i < r.ele.length; i++) x.lineTo(X(r.dist[i]), Y(r.ele[i]));
    x.strokeStyle = c.ink; x.lineWidth = 1.6; x.lineJoin = 'round'; x.stroke();
  }

  /** Affiche le profil : part dévoilée (0 → 1) et point survolé éventuel. */
  draw({ reveal = 1, at = -1 } = {}) {
    const { canvas, route: r, c } = this;
    if (!r) return;
    if (canvas.clientWidth !== this.w || canvas.clientHeight !== this.h) this._paint();
    if (!this.w) return;
    const x = canvas.getContext('2d'), { dpr, w, h } = this;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, canvas.width, canvas.height);
    const cut = Math.round((PAD.l + (w - PAD.l) * reveal) * dpr);
    if (cut > 0) x.drawImage(this.full, 0, 0, cut, canvas.height, 0, 0, cut, canvas.height);
    if (at < 0) return;
    x.scale(dpr, dpr);
    const px = this.X(r.dist[at]), py = this.Y(r.ele[at]);
    x.strokeStyle = c.ink; x.lineWidth = 1.2;
    x.beginPath(); x.moveTo(px, 18); x.lineTo(px, h - PAD.b); x.stroke();
    x.fillStyle = c.bg; x.lineWidth = 3; x.beginPath(); x.arc(px, py, 5.5, 0, 7); x.fill(); x.stroke();
    const label = `${(r.dist[at] / 1000).toFixed(1).replace('.', ',')} km   ${Math.round(r.ele[at])} m   ${(this.g[at] * 100).toFixed(0)} %`;
    x.font = '600 12px Archivo, system-ui, sans-serif'; x.textAlign = 'left';
    const tw = x.measureText(label).width + 16, lx = Math.min(Math.max(px - tw / 2, 0), w - tw);
    x.fillStyle = c.ink; x.beginPath(); x.roundRect(lx, 0, tw, 20, 6); x.fill();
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
