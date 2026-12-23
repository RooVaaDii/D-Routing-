// Choix du départ : adresse ou lieu (propositions pendant la frappe), position GPS, ou point sur
// la carte (géré par js/app.js). Services libres et sans clé :
// - Géoplateforme (IGN / Base adresse nationale) en France, qui autorise la saisie assistée ;
// - Nominatim (OpenStreetMap) ailleurs, seulement sur validation, comme le demandent ses règles.
import { $, toast } from './util.js';
import { diag } from './diag.js';
import { setTyping } from './sheet.js';

const GEOPF = 'https://data.geopf.fr/geocodage';
const NOMINATIM = 'https://nominatim.openstreetmap.org';
let say = () => {}, near = () => null;

/** status(message, erreur?) ; near() → [lat, lon] pour trier les propositions. */
export function initPlace(o) { say = o.status; near = o.near; }

const inFrance = (lat, lon) => lat > 41.2 && lat < 51.3 && lon > -5.6 && lon < 9.9;
const json = async (url, signal) => {
  const r = await fetch(url, { signal: signal || AbortSignal.timeout(8000), headers: { 'Accept-Language': 'fr' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

async function suggest(q, signal) {
  const c = near();
  const p = new URLSearchParams({ text: q, type: 'StreetAddress,PositionOfInterest', maximumResponses: 5 });
  if (c && inFrance(...c)) p.set('lonlat', `${c[1].toFixed(3)},${c[0].toFixed(3)}`);
  const js = await json(`${GEOPF}/completion/?${p}`, signal);
  const seen = new Set();
  return (js.results || []).map((r) => {
    const cut = r.fulltext.lastIndexOf(', ');
    return { lat: r.y, lng: r.x, name: cut > 0 ? r.fulltext.slice(0, cut) : r.fulltext, where: cut > 0 ? r.fulltext.slice(cut + 2) : '' };
  }).filter((x) => x.lat && !seen.has(x.name + x.where) && seen.add(x.name + x.where));
}

/** Recherche mondiale, sur validation. */
async function search(q) {
  const res = await json(`${NOMINATIM}/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`);
  return res.map((x) => { const [name, ...rest] = x.display_name.split(', '); return { lat: +x.lat, lng: +x.lon, name, where: rest.slice(0, 3).join(', ') }; });
}

/** Adresse d'un point, ou null. */
export async function reverse(lat, lon) {
  try {
    if (inFrance(lat, lon)) {
      const f = (await json(`${GEOPF}/reverse?lat=${lat}&lon=${lon}&limit=1`)).features?.[0]?.properties;
      if (f?.name && f.distance < 300) return f.city ? `${f.name}, ${f.city}` : f.name;
    }
    const js = await json(`${NOMINATIM}/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lon}`), a = js.address || {};
    const street = [a.house_number, a.road || a.pedestrian || a.footway || a.path].filter(Boolean).join(' ');
    return [street, a.city || a.town || a.village || a.suburb].filter(Boolean).join(', ') || js.display_name || null;
  } catch { return null; }
}

/**
 * Champ de lieu avec propositions pendant la frappe (départ ou arrivée).
 * ids : { form, input, list, clear } ; onPick({ lat, lng, label }) ; onClear() si on vide le champ.
 */
export function placeField(ids, { onPick, onClear }) {
  const input = $(ids.input), list = $(ids.list), clear = $(ids.clear);
  let items = [], active = -1, timer = 0, ctrl = null, label = '';

  function show(res) {
    items = res; active = -1;
    list.replaceChildren(...res.map((x, i) => {
      const li = document.createElement('li');
      li.id = `${ids.list}-${i}`; li.role = 'option';
      const b = document.createElement('b'), s = document.createElement('small');
      b.textContent = x.name; s.textContent = x.where;
      li.append(b, s);
      // pointerdown garderait le clavier ouvert : on choisit au clic, sans perdre le champ avant.
      li.addEventListener('mousedown', (e) => e.preventDefault());
      li.onclick = () => choose(x);
      return li;
    }));
    list.hidden = !res.length;
    input.setAttribute('aria-expanded', String(!!res.length));
  }
  const close = () => { ctrl?.abort(); clearTimeout(timer); show([]); input.blur(); };
  const choose = (x) => { close(); onPick({ lat: x.lat, lng: x.lng, label: x.where ? `${x.name}, ${x.where}` : x.name }); };
  /** Nom du lieu dans le champ ; ne touche pas à une saisie en cours. */
  const setLabel = (text) => {
    label = text;
    if (document.activeElement === input) return;
    input.value = text; clear.hidden = !text;
  };

  input.addEventListener('focus', () => { setTyping(true); input.select(); });
  input.addEventListener('blur', () => { setTyping(false); if (!input.value.trim()) setLabel(label); });
  input.addEventListener('input', () => {
    const q = input.value.trim();
    clear.hidden = !input.value;
    clearTimeout(timer); ctrl?.abort();
    if (q.length < 3) return show([]);
    timer = setTimeout(async () => {
      ctrl = new AbortController();
      try { show(await suggest(q, ctrl.signal)); } catch { /* frappe suivante, ou validation */ }
    }, 180);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return close();
    if (!items.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    [...list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    input.setAttribute('aria-activedescendant', `${ids.list}-${active}`);
  });
  clear.onclick = () => { input.value = ''; clear.hidden = true; show([]); if (onClear) onClear(); else input.focus(); };
  $(ids.form).addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    if (items.length) return choose(items[Math.max(0, active)]);
    clearTimeout(timer); ctrl?.abort();
    say('Recherche du lieu…');
    try {
      const res = await suggest(q).catch(() => []);
      const all = res.length ? res : await search(q);
      say('');
      if (!all.length) return say('Lieu introuvable. Ajoute la ville, ou touche la carte.', true);
      if (all.length === 1) choose(all[0]); else show(all);
    } catch { say('La recherche de lieu ne répond pas. Touche la carte pour placer le point.', true); }
  });
  return { setLabel };
}

/** Où débloquer la position, selon l'appareil : un refus passé ne se redemande pas tout seul. */
function unblock() {
  const ua = navigator.userAgent;
  if (!/iPhone|iPad|iPod/.test(ua)) return 'Localisation bloquée pour ce site. Autorise-la avec l’icône à gauche de l’adresse, puis réessaie.';
  const where = /CriOS/.test(ua) ? 'Chrome' : /FxiOS/.test(ua) ? 'Firefox' : 'Sites web Safari';
  return `Localisation bloquée. Dans Réglages, Confidentialité et sécurité, Service de localisation, ${where} : choisis « Lorsque l’app est active », puis recharge la page.`;
}

/**
 * Position du téléphone. Deux demandes en parallèle : une rapide (Wi-Fi, antennes), qui place le
 * point tout de suite, et une précise (GPS), qui le corrige ensuite. btn : bouton touché, il clignote
 * pendant l'attente. onPick(lieu, { refine }).
 */
export function locate(btn, onPick) {
  const tell = (msg) => toast(msg, { ms: 12000 });
  if (btn.classList.contains('busy')) return;
  if (!navigator.geolocation) return tell('Ce navigateur ne donne pas la position. Touche la carte pour placer le départ.');
  btn.classList.add('busy');
  let got = null, failed = 0, denied = false;
  const stop = () => { btn.classList.remove('busy'); clearTimeout(silent); };
  // Le délai du navigateur ne compte pas tant qu'il attend une autorisation : certains (pages ouvertes
  // dans une autre appli) ne posent jamais la question. Une réponse tardive reste acceptée.
  const silent = setTimeout(() => { btn.classList.remove('busy'); tell('Pas de réponse pour ta position. Accepte la demande si elle s’affiche ; sinon, ouvre la page dans Safari ou touche la carte.'); }, 9000);
  const ok = ({ coords: c }) => {
    const first = !got;
    if (!first && c.accuracy >= got.accuracy * 0.7) return;
    got = c; stop();
    onPick({ lat: c.latitude, lng: c.longitude, me: true }, { refine: !first });
    // On ne s'en plaint que si la position précise n'arrive pas dans la foulée.
    if (c.accuracy > 500) setTimeout(() => { if (got === c) tell(`Position approximative, à ${c.accuracy > 950 ? `${Math.round(c.accuracy / 1000)} km` : `${Math.round(c.accuracy / 100) * 100} m`} près.`); }, 4000);
  };
  const ko = (e) => {
    denied ||= e.code === 1;
    diag.log(`position : erreur ${e.code} ${e.message || ''}`);
    if (++failed < 2 || got) return;
    stop();
    tell(denied ? unblock() : 'Position introuvable pour le moment. Réessaie dehors, ou touche la carte.');
  };
  navigator.geolocation.getCurrentPosition(ok, ko, { enableHighAccuracy: false, timeout: 10000, maximumAge: 120000 });
  navigator.geolocation.getCurrentPosition(ok, ko, { enableHighAccuracy: true, timeout: 25000, maximumAge: 10000 });
}
