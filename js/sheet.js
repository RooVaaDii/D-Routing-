// La feuille : trois vues (réglages, recherche, résultat). Sur téléphone, elle se tire au doigt
// entre des crans calculés d'après son contenu ; sur grand écran, sa hauteur suit le contenu.
import { $, isPhone } from './util.js';

const VIEWS = ['setup', 'hills', 'search', 'result'];
const sheet = $('sheet'), grab = $('grab'), foot = sheet.querySelector('.foot');
let state = 'setup', snap = 'mid', height = 0, typing = false;
let onSettle = () => {};

export const getState = () => state;
export const setTyping = (on) => { typing = on; layout(); };
export function onSheetSettle(fn) { onSettle = fn; }

/**
 * Résultat réduit : seulement les variantes et un petit relief, à faire glisser en regardant la carte
 * (voir style.css, #sheet.mini). natural : hauteur du contenu complet, à garder quand il est masqué.
 */
const MINI = 158;
let natural = 0;
const setMini = (on) => { if (sheet.classList.contains('mini') !== on) sheet.classList.toggle('mini', on); };

/** Crans disponibles (px) : réduit, normal, entier. */
function snaps() {
  const H = innerHeight, view = $('view-' + state), inner = view.firstElementChild;
  const chrome = grab.offsetHeight + foot.offsetHeight;
  if (!sheet.classList.contains('mini')) natural = inner.offsetHeight;
  const full = Math.min(chrome + natural, H * 0.9);
  const mid = Math.min(full, H * { setup: 0.78, hills: 0.56, search: 0.9, result: 0.65 }[state]);
  if (state === 'result') return { peek: Math.min(mid, chrome + MINI), mid, full };
  // Réduit : le départ (réglages) ou les deux premières côtes restent visibles.
  const keep = state === 'setup' ? inner.querySelector('.goal-row') : inner.querySelector('.hills li:nth-child(2)');
  const peek = keep ? Math.min(mid, chrome + keep.offsetTop - inner.offsetTop + 4) : mid;
  return { peek, mid, full };
}

/** Applique la hauteur du cran courant. */
export function layout() {
  if (!isPhone()) { sheet.style.removeProperty('--h'); setMini(false); return; }
  setMini(state === 'result' && snap === 'peek');
  const next = typing ? innerHeight * 0.92 : snaps()[snap];
  if (Math.abs(next - height) < 1) return;
  height = next;
  sheet.style.setProperty('--h', `${height}px`);
}

/** Rend la carte visible si la feuille la couvre entièrement. */
export function showMap() { if (isPhone() && snap === 'full') { snap = 'mid'; layout(); } }

export function setState(s) {
  setMini(false);
  state = s;
  sheet.dataset.state = s;
  document.body.classList.toggle('searching', s === 'search');
  for (const v of VIEWS) {
    const el = $('view-' + v);
    el.hidden = v !== s;
    el.classList.toggle('enter', v === s);
    if (v === s) el.scrollTop = 0;
  }
  snap = 'mid';
  layout();
}

/** Partie de la carte non couverte par la feuille, une fois celle-ci en place (px). */
export function visibleBox() {
  if (isPhone()) return { left: 0, top: 0, right: innerWidth, bottom: innerHeight - (height || sheet.offsetHeight) };
  return { left: sheet.getBoundingClientRect().right, top: 0, right: innerWidth, bottom: innerHeight };
}

// --- Geste ------------------------------------------------------------------------------------

let drag = null; // { y, h, last, v }
const begin = (y) => { drag = { y, h: height, last: y, t: performance.now(), v: 0, moved: false }; };
function move(y) {
  const now = performance.now(), dt = Math.max(1, now - drag.t);
  drag.v = drag.v * 0.6 + ((y - drag.last) / dt) * 0.4; drag.last = y; drag.t = now;
  if (!drag.moved && Math.abs(y - drag.y) < 4) return;
  if (!drag.moved) { drag.moved = true; drag.s = snaps(); sheet.classList.add('dragging'); }
  let h = drag.h - (y - drag.y);
  if (h > drag.s.full) h = drag.s.full + (h - drag.s.full) * 0.2; // résistance au bout
  if (h < drag.s.peek) h = drag.s.peek - (drag.s.peek - h) * 0.3;
  height = h;
  if (state === 'result') setMini(h < (drag.s.peek * 2 + drag.s.mid) / 3); // le contenu bascule en cours de geste
  sheet.style.setProperty('--h', `${h}px`);
}
function end() {
  if (!drag) return false;
  const { moved, v, s } = drag;
  drag = null;
  if (!moved) return false;
  sheet.classList.remove('dragging');
  // Le cran visé est celui où le geste arriverait avec son élan.
  const aim = height - v * 160;
  snap = Object.keys(s).reduce((a, b) => (Math.abs(s[b] - aim) < Math.abs(s[a] - aim) ? b : a));
  height = 0; layout();
  onSettle(snap);
  return true;
}

let swallow = false; // le relâchement d'un glissement ne compte pas comme un toucher
grab.addEventListener('pointerdown', (e) => { if (!isPhone()) return; swallow = false; begin(e.clientY); grab.setPointerCapture(e.pointerId); });
grab.addEventListener('pointermove', (e) => { if (drag) move(e.clientY); });
for (const t of ['pointerup', 'pointercancel']) grab.addEventListener(t, () => { swallow = end(); if (!swallow && t === 'pointerup') toggle(); });
function toggle() { snap = snap === 'peek' ? 'mid' : 'peek'; layout(); onSettle(snap); }
$('handle').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });

// Tirer le contenu : quand il est en haut, la feuille suit le doigt ; sinon il défile normalement.
for (const v of VIEWS) {
  const view = $('view-' + v);
  let t0 = null, mode = null;
  view.addEventListener('touchstart', (e) => {
    mode = null;
    t0 = isPhone() && !typing && e.touches.length === 1 && !e.target.closest('input[type=range], canvas') ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  }, { passive: true });
  view.addEventListener('touchmove', (e) => {
    if (!t0) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (!mode) {
      const dy = y - t0.y;
      if (Math.abs(dy) < 6 && Math.abs(x - t0.x) < 6) return;
      const s = snaps();
      mode = Math.abs(dy) > Math.abs(x - t0.x) && ((dy > 0 && view.scrollTop <= 0) || (dy < 0 && height < s.full - 2 && state !== 'hills')) ? 'sheet' : 'scroll'; // côtes du coin : la liste défile, la carte reste visible
      if (mode === 'sheet') begin(y);
    }
    if (mode === 'sheet') { if (e.cancelable) e.preventDefault(); move(y); }
  }, { passive: false });
  for (const t of ['touchend', 'touchcancel']) view.addEventListener(t, () => { if (mode === 'sheet') end(); });
  // Le contenu change de taille (options ouvertes, message…) : la feuille s'ajuste.
  new ResizeObserver(() => { if (!drag && v === state) layout(); }).observe(view.firstElementChild);
}
new ResizeObserver(() => { if (!drag) layout(); }).observe(foot);
addEventListener('resize', () => { height = 0; layout(); });
