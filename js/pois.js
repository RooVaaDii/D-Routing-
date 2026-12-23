// Points d'eau et toilettes le long du parcours (OpenStreetMap, via les tuiles déjà chargées).
import { $, fmtKm, store } from './util.js';

const KEY = 'dre-pois-v1', NEAR = 70; // distance maximale au tracé (m)
const shown = { water: true, wc: false, ...store.get(KEY, {}) };
/** Dessins dans un carré de 16 × 16, partagés par les boutons, la carte et le profil. */
export const GLYPH = {
  water: 'M8 1.2 12.2 7.4A4.9 4.9 0 1 1 3.8 7.4Z',
  wc: 'M3 1.5h3v3H3zM2 5.5h5V10H6v4.5H3V10H2zM10 1.5h3v3h-3zM10.2 5.5h2.6L14.5 11H13v3.5h-3V11H8.5z',
};
const icon = (type) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${GLYPH[type]}" fill="currentColor"/></svg>`;
let list = [], render = () => {};

/** Ceux qui bordent le tracé, avec la distance parcourue au passage (`at`, m) ; un seul par endroit. */
export function poisAlong(r, pois) {
  const kx = 111195 * Math.cos(r.lat[0] * Math.PI / 180), ky = 111195, out = [];
  for (const p of pois || []) {
    let best = NEAR * NEAR, at = -1;
    for (let i = 0; i < r.lat.length; i++) {
      const dx = (r.lon[i] - p.lon) * kx, dy = (r.lat[i] - p.lat) * ky, d = dx * dx + dy * dy;
      if (d < best) { best = d; at = r.dist[i]; }
    }
    if (at >= 0) out.push({ ...p, at });
  }
  out.sort((a, b) => a.at - b.at);
  return out.filter((p, i) => !out.slice(0, i).some((q) => q.type === p.type && Math.hypot((q.lon - p.lon) * kx, (q.lat - p.lat) * ky) < 60));
}

/** Boutons du résultat. onChange(liste visible) redessine les repères sur la carte. */
export function showPois(pois, onChange) {
  list = pois || []; render = onChange; update();
}
/** fresh : type qui vient d'être affiché, pour l'animer sur la carte. */
function update(fresh = null) {
  $('pois').hidden = !list.length;
  for (const b of $('pois').children) {
    const type = b.dataset.poi, n = list.filter((p) => p.type === type).length;
    const text = document.createElement('span'), title = document.createElement('b'), hint = document.createElement('small');
    title.textContent = type === 'water' ? (n > 1 ? `${n} points d’eau` : n ? '1 point d’eau' : 'Pas d’eau') : n ? `${n} toilettes` : 'Pas de toilettes';
    hint.textContent = !n ? 'le long du parcours' : shown[type] ? 'Affichés sur la carte' : 'Voir sur la carte';
    if (n && type === 'wc' && shown.wc) hint.textContent = 'Affichées sur la carte';
    text.append(title, hint);
    b.innerHTML = icon(type); b.append(text);
    b.disabled = !n;
    b.setAttribute('aria-pressed', String(!!n && shown[type]));
  }
  const first = shown.water && list.find((p) => p.type === 'water');
  $('poiNote').hidden = !first;
  if (first) $('poiNote').textContent = `Premier point d’eau au km ${fmtKm(first.at)}. Certaines fontaines sont coupées l’hiver.`;
  render(list.filter((p) => shown[p.type]).map((p) => ({ ...p, icon: icon(p.type), label: `${p.type === 'water' ? 'Eau' : 'Toilettes'}, km ${fmtKm(p.at)}` })), fresh);
}
$('pois').addEventListener('click', (e) => {
  const type = e.target.closest('button')?.dataset.poi;
  if (!type) return;
  shown[type] = !shown[type]; store.set(KEY, shown); update(shown[type] ? type : null);
});
