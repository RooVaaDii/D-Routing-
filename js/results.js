// Vue « résultat » : variantes, chiffres, profil, export, et mémoire du dernier parcours.
import { $, fmtInt, fmtKm, countUp, store } from './util.js';
import { Profile, CLIMB } from './profile.js';
import { mainClimbs } from './graph.js';
import { toGpx, saveFile } from './gpx.js';

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const access = (c) => (c.exit == null || Math.abs(c.exit - c.approach) < 50 ? `Accès depuis le départ : ${fmtKm(c.approach)} km, aller puis retour`
  : `Accès : ${fmtKm(c.approach)} km depuis le départ, puis ${fmtKm(c.exit)} km jusqu’à l’arrivée`);
/** Passages répétés, dès qu'ils comptent : exacts (m) si l'option est active, sinon en part du tracé. */
function twice(r) {
  if (r.kind !== 'loop') return '';
  if (r.dup > 120) return `${fmtInt(Math.round(r.dup / 10) * 10)} m sont parcourus deux fois, faute d’autre chemin. `;
  return r.dup === undefined && r.overlap > 0.05 ? `${Math.round(r.overlap * 100)} % du tracé est emprunté deux fois. ` : '';
}
const LAST = 'dplus-last-v1';
let results = [], current = 0, context = {}, profile = null;
let onShow = () => {}, onHover = () => {};

export function initResults(o) { onShow = o.onShow; onHover = o.onHover; profile = new Profile($('profile'), o.colors); }
export const currentRoute = () => results[current];
export const allRoutes = () => results;
export const currentIndex = () => current;
export const drawProfile = (reveal) => profile.draw({ reveal });
/** Points d'eau et toilettes à montrer sous le profil : [{ type, at }]. */
export const markProfile = (marks) => { profile.setMarks(marks); if (results[current]) profile.draw(); };

/** ctx : { goal: { up, lo, hi, maxKm } | null, demSource } */
export function setResults(routes, ctx) {
  results = routes; context = ctx;
  $('variants').replaceChildren(...routes.map((r, i) => {
    const b = document.createElement('button'), up = document.createElement('b'), km = document.createElement('small');
    b.type = 'button'; b.role = 'tab';
    up.textContent = `+${fmtInt(r.up)} m`; km.textContent = `${fmtKm(r.distance)} km`;
    b.append(up, km);
    b.onclick = () => { if (i !== current) show(i); };
    return b;
  }));
  $('variants').hidden = routes.length < 2;
}

export function show(i) {
  current = i;
  const r = results[i];
  [...$('variants').children].forEach((b, k) => { b.classList.toggle('on', k === i); b.setAttribute('aria-selected', String(k === i)); });
  $('rUp').closest('.hero').classList.toggle('long', r.up >= 1000);
  countUp($('rUp'), r.up, (x) => `+${fmtInt(x)}`);
  countUp($('rDist'), r.distance, fmtKm);

  // Côtes de la séance : une ligne par côte (montées, longueur, pente, gain).
  const row = (c) => `<li><b>×${c.reps}</b><span>${c.name ? `${esc(c.name)}, ` : ''}${fmtInt(c.length)} m à ${(c.grade * 100).toFixed(1).replace('.', ',')} %</span><b>+${fmtInt(c.gain)} m</b></li>`;
  $('rClimb').hidden = r.kind === 'loop';
  $('rClimb').innerHTML = r.kind === 'repeat'
    ? `${row(r.climb)}<li class="sub">${access(r.climb)}</li>`
    : (r.circuit || []).map(row).join('');

  // Objectif dénivelé hors d'atteinte : on le dit, et on propose quoi changer.
  const { goal } = context, off = goal && (r.up < goal.lo || r.up > goal.hi);
  $('rGoal').hidden = !off;
  if (off) {
    $('rGoal').textContent = r.up > goal.hi ? `Un peu plus que les +${fmtInt(goal.up)} m visés : pas de parcours plus juste ici.`
      : context.strict ? `Sans repasser au même endroit, +${fmtInt(r.up)} m est le mieux trouvé ici. Pour viser +${fmtInt(goal.up)} m, désactive « Ne pas repasser au même endroit » ou choisis « Répétitions de côte ».`
      : `+${fmtInt(goal.up)} m, c’est trop pour ce coin : +${fmtInt(r.up)} m est le mieux trouvé. Essaie un départ plus vallonné ou une marge plus large.`;
  }
  if (context.shared) { $('rGoal').hidden = false; $('rGoal').textContent = 'Ce parcours t’a été partagé. Touche « Modifier » pour en chercher un autre depuis le même départ.'; }
  const facts = [
    ['Descente', `${fmtInt(r.down)} m`], ['Altitude', `${fmtInt(r.minEle)} à ${fmtInt(r.maxEle)} m`],
    ['Par km', `+${fmtInt(r.up / (r.distance / 1000))} m`],
    r.kind === 'repeat' ? ['Répétitions', r.climb.reps] : ['Montées', mainClimbs(r.ele).length],
  ];
  $('rFacts').innerHTML = facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  $('source').textContent = `${twice(r)}Rues OpenStreetMap${context.demSource ? `, altitudes ${context.demSource}` : ''}.`;
  profile.setRoute(r);
  onShow(i);
}

// --- Curseur synchronisé profil ↔ carte ------------------------------------------------------------

const canvas = $('profile');
let frame = 0, lastX = 0;
let press = null; // appui en cours : { x, y, drag }, drag dès que le doigt a vraiment bougé
function hover(e) {
  if (!results[current]) return;
  lastX = e.clientX;
  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press.drag = true;
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    const r = results[current], i = profile.indexAt(lastX - canvas.getBoundingClientRect().left);
    profile.draw({ at: i });
    onHover({ lat: r.lat[i], lon: r.lon[i], ele: r.ele[i], high: (r.ele[i] - r.minEle) / Math.max(20, r.maxEle - r.minEle), climb: profile.g[i] >= CLIMB, drag: !!press?.drag });
  });
}
const leave = () => { cancelAnimationFrame(frame); frame = 0; if (results[current]) profile.draw(); onHover(null); };
canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); press = { x: e.clientX, y: e.clientY, drag: false }; hover(e); });
canvas.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false }); // Safari : pas de défilement pendant le geste
canvas.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons) hover(e); });
for (const t of ['pointerup', 'pointercancel', 'pointerleave']) canvas.addEventListener(t, (e) => { press = null; if (e.pointerType !== 'mouse' || t === 'pointerleave') leave(); else hover(e); });
// Panneau réduit ou agrandi, écran tourné : même dessin, à la nouvelle taille.
new ResizeObserver(() => { if (results[current] && canvas.clientWidth) profile.draw(profile.last); }).observe(canvas);

// --- Export ---------------------------------------------------------------------------------------------

$('gpx').onclick = () => {
  const r = results[current];
  if (!r) return;
  const label = r.kind === 'repeat' ? `Côte x${r.climb.reps}` : r.kind === 'circuit' ? `Côtes x${r.circuit[0].reps}` : 'Boucle';
  const name = `${label} ${fmtKm(r.distance)} km +${fmtInt(r.up)} m`;
  const file = `dre-${label.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-')}-${(r.distance / 1000).toFixed(1)}km-${Math.round(r.up)}m.gpx`;
  saveFile(toGpx(r, name), file);
};

// --- Dernier parcours : retrouvé si l'appli a été fermée entre-temps -------------------------------------

const num = (a, d) => Array.from(a, (x) => +x.toFixed(d));
export function rememberResults(start, end) {
  const keep = ({ lat, lon, ele, dist, distance, up, down, minEle, maxEle, bigClimbs, kind, overlap, dup, climb, circuit, pois }) => ({
    lat: num(lat, 6), lon: num(lon, 6), ele: num(ele, 1), dist: num(dist, 0), distance, up, down, minEle, maxEle, bigClimbs, kind, overlap, dup, circuit, pois,
    climb: climb && { ...climb, coords: undefined },
  });
  store.set(LAST, { start, end, context, routes: results.map(keep) });
}
export const lastResults = () => store.get(LAST);
