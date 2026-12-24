// Réglages : lecture, affichage et mémorisation.
import { $, fmtInt, fmtDec, store } from './util.js';

const PREFS = 'dplus-prefs-v2';
const val = (name) => document.querySelector(`input[name=${name}]:checked`).value;
let reps = 0;
let listener = () => {};

/** Appelée à chaque réglage ; `area` : la zone à charger a pu changer. */
export function onSettings(fn) { listener = fn; }

/** Tous les réglages courants, prêts à l'emploi. */
export function settings() {
  const up = val('goal') === 'up', tol = +val('tol'), mode = val('mode');
  const d = +$('dist').value, u = +$('up').value;
  // Objectif dénivelé : la distance est libre, jusqu'à ~1 km pour 25 m de D+ (24 km au plus).
  const upMax = Math.min(24, Math.max(4, u / 25));
  return {
    up: up ? u : 0, tol, mode, reps, dist: d,
    dmin: up ? 1 : d * (1 - tol), dmax: up ? upMax : d * (1 + tol),
    surface: val('surface'), cap: +val('cap'), maxClimbs: +val('maxc'),
    stairs: $('stairs').checked, reuse: $('optReuse').checked, street: $('optStreet').checked,
    // Rayon à charger : une boucle s'éloigne rarement de plus du quart de sa longueur, et
    // au-delà de 5 km le réseau d'une grande ville ne tient plus en mémoire sur un téléphone.
    radius: up ? clamp(upMax * 200, 1500, 4500) : clamp(d * (1 + tol) * 300, 1200, 5000),
  };
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function savePrefs() {
  store.set(PREFS, {
    dist: $('dist').value, up: $('up').value, goal: val('goal'), tol: val('tol'), mode: val('mode'), surface: val('surface'),
    cap: val('cap'), maxc: val('maxc'), reps, stairs: $('stairs').checked, reuse: $('optReuse').checked, street: $('optStreet').checked,
  });
}

function render() {
  const s = settings(), up = s.up > 0;
  $('dist').hidden = up; $('up').hidden = !up;
  $('goalOut').textContent = up ? `+${fmtInt(s.up)}` : fmtDec(s.dist);
  $('goalUnit').textContent = up ? 'm' : 'km';
  $('tolLabel').textContent = up ? 'Marge sur le dénivelé' : 'Marge sur la distance';
  $('rangeOut').textContent = up
    ? `entre ${fmtInt(s.up * (1 - s.tol))} et ${fmtInt(s.up * (1 + s.tol))} m`
    : `entre ${fmtDec(s.dmin)} et ${fmtDec(s.dmax)} km`;
  const range = $(up ? 'up' : 'dist');
  scale(range, up ? { step: 50, major: 250, label: 500 } : { step: 1, major: 5, label: 10 });

  const rep = s.mode === 'repeat';
  $('modeHelp').textContent = rep
    ? 'Une séance : monter et redescendre une ou plusieurs côtes.'
    : up ? 'La boucle la plus courte qui atteint ce dénivelé.' : 'Une boucle qui enchaîne les meilleures montées du coin.';
  $('repsRow').hidden = !rep;
  $('repsOut').textContent = reps ? `×${reps}` : 'Auto';
  $('repsHelp').textContent = reps
    ? `Un circuit de plusieurs côtes, chacune montée ${reps} fois.`
    : up ? 'La meilleure côte du coin, autant de fois qu’il faut.' : 'La meilleure côte du coin, autant de fois que possible.';
  document.querySelector('.loop-only').hidden = rep;

  // Résumé des options, visible même repliées : seulement ce qui s'écarte de l'ordinaire.
  const sum = [];
  if (!rep) {
    if (s.cap !== 2) sum.push(s.cap ? `même côte ${s.cap} fois` : 'même côte sans limite');
    if (s.maxClimbs) sum.push(`${s.maxClimbs} montées`);
    if (!s.reuse) sum.push('mêmes mètres permis');
    if (!s.street) sum.push('même rue permise');
  }
  if (s.surface !== 'mixed') sum.push(s.surface === 'road' ? 'route' : 'chemin');
  if (s.stairs) sum.push('sans escaliers');
  const text = sum.join(', ');
  $('optSummary').textContent = text ? text[0].toUpperCase() + text.slice(1) : 'Par défaut';

  for (const seg of document.querySelectorAll('.seg')) {
    const inputs = [...seg.querySelectorAll('input')];
    seg.style.setProperty('--n', inputs.length);
    seg.style.setProperty('--i', inputs.findIndex((x) => x.checked));
  }
}

/** Règle graduée sous le curseur ; les traits déjà dépassés sont à l'encre. */
let drawn = '';
function scale(range, { step, major, label }) {
  const svg = $('scale'), min = +range.min, max = +range.max, value = +range.value;
  if (drawn !== range.id) {
    drawn = range.id;
    let html = '';
    for (let v = Math.ceil(min / step) * step; v <= max; v += step) {
      const x = `${(((v - min) / (max - min)) * 100).toFixed(2)}%`, tall = v % major === 0;
      html += `<line x1="${x}" x2="${x}" y1="${tall ? 20 : 27}" y2="36" data-v="${v}"/>`;
      if (v % label === 0) html += `<text x="${x}" y="49">${fmtInt(v)}</text>`;
    }
    svg.innerHTML = html;
  }
  for (const l of svg.querySelectorAll('line')) l.classList.toggle('on', +l.dataset.v <= value);
}

// --- Démarrage -----------------------------------------------------------------------------------

const prefs = store.get(PREFS, {});
for (const id of ['dist', 'up']) if (prefs[id]) $(id).value = prefs[id];
for (const k of ['goal', 'tol', 'mode', 'surface', 'cap', 'maxc']) {
  const el = prefs[k] != null && document.querySelector(`input[name=${k}][value="${prefs[k]}"]`);
  if (el) el.checked = true;
}
reps = prefs.reps || 0;
$('stairs').checked = !!prefs.stairs;
$('optReuse').checked = prefs.reuse !== false;
$('optStreet').checked = prefs.street !== false;
render();

$('view-setup').addEventListener('input', (e) => { if (e.target.matches('input[type=range]')) render(); });
$('view-setup').addEventListener('change', (e) => {
  if (e.target.id === 'address') return;
  render(); savePrefs(); listener();
});
const setReps = (n) => { reps = clamp(n, 0, 20); render(); savePrefs(); };
$('repsMinus').onclick = () => setReps(reps - 1);
$('repsPlus').onclick = () => setReps(reps + 1);
