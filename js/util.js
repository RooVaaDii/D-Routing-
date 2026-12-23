// Petits outils partagés par l'interface.
export const $ = (id) => document.getElementById(id);
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
export const isPhone = () => innerWidth <= 720;

export const fmtInt = (x) => Math.round(x).toLocaleString('fr-FR');
export const fmtDec = (x) => x.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
export const fmtKm = (m) => (m / 1000).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Stockage local tolérant (navigation privée, quota). */
export const store = {
  get(key, fallback = null) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* indisponible */ } },
};

/** Compte jusqu'à `to` en suivant les images de l'écran. */
export function countUp(el, to, fmt, ms = 900) {
  const id = el._count = (el._count || 0) + 1;
  if (reduceMotion) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const tick = (now) => {
    if (el._count !== id) return;
    const k = Math.min(1, (now - t0) / ms);
    el.textContent = fmt(to * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

let toastTimer = 0;
/** Message bref en haut de l'écran, avec une action éventuelle. */
export function toast(text, { action, onAction, ms = 5000 } = {}) {
  const el = $('toast'), [span, btn] = el.children;
  span.textContent = text; btn.textContent = action || '';
  btn.onclick = () => { el.hidden = true; onAction?.(); };
  el.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}
