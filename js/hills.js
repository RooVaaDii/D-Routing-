// Liste des côtes du coin : une ligne par côte, avec son profil en lames.
import { $, fmtInt, fmtKm } from './util.js';
import { cut } from './profile.js';

const pct = (g) => `${(g * 100).toFixed(1).replace('.', ',')} %`;

/** Profil miniature : l'échelle des hauteurs est commune à toute la liste, pour les comparer d'un coup d'œil. */
function sketch(h, top) {
  const W = 54, H = 34, lo = h.ele[0], Y = (e) => H - 2 - (Math.max(0, e - lo) / top) * (H - 3);
  const d = cut({ ...h, distance: h.dist[h.dist.length - 1] }, W, { slab: 2.6, gap: 1.4, Y })
    .map((s) => `M${s.x0.toFixed(1)} ${H}${s.top.map((p) => `L${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('')}L${s.x1.toFixed(1)} ${H}Z`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`;
}

/** Affiche la liste ; onPick(i) quand on touche une ligne. */
export function renderHills(hills, onPick) {
  const top = Math.max(...hills.map((h) => h.gain));
  $('hillList').replaceChildren(...hills.map((h, i) => {
    const li = document.createElement('li'), b = document.createElement('button'), text = document.createElement('span');
    const name = document.createElement('b'), info = document.createElement('small'), gain = document.createElement('strong');
    name.textContent = hillName(h);
    info.textContent = `${h.length < 2000 ? `${fmtInt(h.length)} m` : `${fmtKm(h.length)} km`} à ${pct(h.grade)}, à ${fmtKm(h.away)} km`;
    gain.textContent = `+${fmtInt(h.gain)} m`;
    text.append(name, info);
    b.type = 'button'; b.innerHTML = sketch(h, top); b.append(text, gain);
    b.onclick = () => onPick(i);
    li.append(b);
    return li;
  }));
}
export const hillName = (h) => h.name || 'Chemin sans nom';
export function markHill(i) {
  [...$('hillList').children].forEach((li, k) => {
    li.firstChild.classList.toggle('on', k === i);
    li.firstChild.setAttribute('aria-pressed', String(k === i));
    if (k === i) li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}
