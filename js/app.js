// Chef d'orchestre : relie la carte, la feuille, le terrain et la recherche.
import { diag } from './diag.js';
import { $, wait, reduceMotion, isPhone, fmtInt, fmtKm, store, toast } from './util.js';
import { maplibregl, createMap, tokens } from './map.js';
import { Scene } from './scene.js';
import { getState, setState, visibleBox, onSheetSettle, layout, showMap } from './sheet.js';
import { settings, savePrefs, onSettings } from './controls.js';
import { initPlace, placeField, reverse, locate } from './place.js';
import { ensureTerrain, isReady, currentArea, onTerrain, solveRoutes, findHills } from './terrain.js';
import { initResults, setResults, show, drawProfile, currentRoute, currentIndex, allRoutes, rememberResults, lastResults, markProfile } from './results.js';
import { renderHills, markHill, hillName } from './hills.js';
import { poisAlong, showPois } from './pois.js';
import { poster, shareUrl, sharedRoute } from './share.js';
import { initPwa, inviteInstall } from './pwa.js';
import { haversine } from './geo.js';
import { saveFile } from './gpx.js';

const START = 'dplus-start-v1', END = 'dre-end-v1';
const T = tokens();
const ms = (t) => (reduceMotion ? 0 : t);

// --- Carte ------------------------------------------------------------------------------------------

const shared = sharedRoute(); // parcours reçu par un lien
let start = store.get(START); // { lat, lng, label }
let end = store.get(END);     // arrivée, si elle n'est pas au départ
let hill = null;              // côte imposée, choisie dans « Côtes du coin »
const map = createMap('map', start ? { center: [start.lng, start.lat], zoom: 14 } : { center: [2.3522, 48.8566], zoom: 12 });
map.on('error', (e) => diag.log(`carte : ${e.error?.message || 'erreur'}`));
let scene = null; // calques animés ; le calcul fonctionne aussi sans eux
const mapDrawn = new Promise((resolve) => map.once('load', resolve)); // premières tuiles affichées
// Le style suffit pour dessiner nos calques : attendre les tuiles bloquerait tout sur un réseau lent.
const mapReady = new Promise((resolve) => map.once('style.load', () => {
  try {
    scene = new Scene(map, { ink: T.ink, accent: T.accent, bg: T.bg, alt: '#8B8D94' }, { below: 'water', labels: 'label-water' });
    scene.onError = (e) => diag.log(`affichage : ${e.message}`);
  } catch (e) { diag.log(`affichage : ${e.message}`); }
  resolve();
}));

const pin = (cls) => Object.assign(document.createElement('div'), { className: cls });
const startEl = pin('pin-start');
const startMarker = new maplibregl.Marker({ element: startEl, draggable: true });
// Curseur du profil : une lame plantée sur le tracé, d'autant plus haute qu'on est haut.
const cursorEl = pin('pin-cursor'), cursorTag = document.createElement('span');
cursorEl.append(cursorTag, document.createElement('i'));
const cursor = new maplibregl.Marker({ element: cursorEl, anchor: 'bottom', offset: [0, 5] });
function moveCursor(p) {
  if (p?.drag) follow(p); else unfollow();
  if (!p) return cursor.remove();
  cursorTag.textContent = `${fmtInt(p.ele)} m`;
  cursorEl.style.setProperty('--h', `${Math.round(16 + 52 * p.high)}px`);
  cursorEl.classList.toggle('climb', p.climb);
  cursor.setLngLat([p.lon, p.lat]).addTo(map);
}
const meMarker = new maplibregl.Marker({ element: pin('pin-me') });
const endMarker = new maplibregl.Marker({ element: pin('pin-end'), draggable: true });
let flags = [], poiMarkers = [];

/** Marges de la carte pour cadrer dans la partie visible, au-dessus ou à côté de la feuille. */
function padding(m = 28) {
  const b = visibleBox();
  return { top: b.top + m + (isPhone() ? 14 : 0), left: b.left + m, right: innerWidth - b.right + m, bottom: innerHeight - b.bottom + m };
}
function flyTo(lngLat, zoom, t = 800) {
  const b = visibleBox();
  map.flyTo({ center: lngLat, zoom, offset: [(b.left + b.right - innerWidth) / 2, (b.top + b.bottom - innerHeight) / 2], duration: ms(t) });
}
const around = ([lat, lng], r) => {
  const dLat = r / 111320, dLon = dLat / Math.cos(lat * Math.PI / 180);
  return [[lng - dLon, lat - dLat], [lng + dLon, lat + dLat]];
};
function boundsOf(r) {
  let w = 180, s = 90, e = -180, n = -90;
  for (let i = 0; i < r.lat.length; i++) { w = Math.min(w, r.lon[i]); e = Math.max(e, r.lon[i]); s = Math.min(s, r.lat[i]); n = Math.max(n, r.lat[i]); }
  return [[w, s], [e, n]];
}

// Pendant qu'on glisse sur le profil, la carte s'approche un peu et accompagne le point ; au relâchement,
// le parcours entier revient à l'écran. Les images intermédiaires sont lissées : le doigt peut sauter
// de 200 m d'un coup sans que la carte saute aussi.
let chase = null; // { x, y, z } : point visé et zoom courants, tx/ty/tz : cibles (repère Mercator 0 → 1)
function follow(p) {
  const m = maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat]);
  if (chase) { chase.tx = m.x; chase.ty = m.y; return; }
  map.stop();
  const b = visibleBox(), z = map.getZoom();
  const mid = maplibregl.MercatorCoordinate.fromLngLat(map.unproject([(b.left + b.right) / 2, (b.top + b.bottom) / 2]));
  chase = { x: mid.x, y: mid.y, z, tx: m.x, ty: m.y, tz: Math.max(z, Math.min(z + 1.6, 15.5)), last: performance.now() };
  requestAnimationFrame(chaseFrame);
}
function chaseFrame(now) {
  const c = chase;
  if (!c) return;
  const dt = Math.min(64, now - c.last), ease = (tau) => (reduceMotion ? 1 : 1 - Math.exp(-dt / tau));
  c.last = now;
  c.x += (c.tx - c.x) * ease(130); c.y += (c.ty - c.y) * ease(130); c.z += (c.tz - c.z) * ease(200);
  // Le point suivi se place au milieu de la partie visible, au-dessus de la feuille (un peu plus bas
  // que le centre : la lame du repère se dresse au-dessus de lui).
  const b = visibleBox(), px = 512 * 2 ** c.z;
  const dx = (b.left + b.right - innerWidth) / 2, dy = (b.top + b.bottom - innerHeight) / 2 + 24;
  map.jumpTo({ center: new maplibregl.MercatorCoordinate(c.x - dx / px, c.y - dy / px).toLngLat(), zoom: c.z });
  requestAnimationFrame(chaseFrame);
}
function unfollow() {
  if (!chase) return;
  chase = null;
  if (getState() === 'result') frameRoute(ms(650));
}

// --- Ligne d'état et progression --------------------------------------------------------------------------

const status = (msg = '', error = false) => { $('status').textContent = msg; $('status').classList.toggle('error', error); };
const progress = (p) => { $('bar').classList.toggle('off', p == null); if (p != null) $('bar').style.setProperty('--p', p.toFixed(3)); };

// --- Départ et arrivée ------------------------------------------------------------------------------------------

initPlace({ status, near: () => { const c = map.getCenter(); return [c.lat, c.lng]; } });
const startField = placeField({ form: 'addressForm', input: 'address', list: 'suggestions', clear: 'clear' }, { onPick: setStart });
const endField = placeField({ form: 'endForm', input: 'endInput', list: 'endSuggestions', clear: 'endClear' }, { onPick: setEnd, onClear: () => removeEnd() });
const POINT = 'Point sur la carte';

async function setStart({ lat, lng, label = null, me = false }, { fly = true } = {}) {
  start = { lat, lng, label };
  if (getState() !== 'setup') { clearRoutes(); clearHills(); setState('setup'); }
  startMarker.setLngLat([lng, lat]).addTo(map);
  startEl.classList.remove('drop'); void startEl.offsetWidth; startEl.classList.add('drop');
  if (me) meMarker.setLngLat([lng, lat]).addTo(map);
  if (fly) flyTo([lng, lat], Math.max(map.getZoom(), 14.5));
  $('go').setAttribute('aria-disabled', 'false');
  $('lastRoute').hidden = true;
  status();
  preload();
  startField.setLabel(label || POINT);
  store.set(START, start);
  if (label) return;
  const mine = start, found = await reverse(lat, lng);
  if (found && start === mine) { start.label = found; startField.setLabel(found); store.set(START, start); }
}
startMarker.on('dragend', () => { const { lat, lng } = startMarker.getLngLat(); setStart({ lat, lng }, { fly: false }); });
// À côté de l'adresse : partir de ma position. Sur la carte : s'y centrer, sans toucher au départ.
$('hereBtn').onclick = () => {
  let placed = null;
  locate($('hereBtn'), (spot, { refine }) => {
    // La position précise arrive après coup : elle ne remplace que le point approximatif, sans rien interrompre.
    if (refine && (start !== placed || getState() !== 'setup')) return;
    setStart(spot, { fly: !refine });
    placed = start;
  });
};
$('geoBtn').onclick = () => locate($('geoBtn'), ({ lat, lng }, { refine }) => {
  meMarker.setLngLat([lng, lat]).addTo(map);
  if (!refine) flyTo([lng, lat], Math.max(map.getZoom(), 15));
});

/** Ouvre le champ d'arrivée : tant qu'elle n'est pas placée, toucher la carte la pose. */
function askEnd(open) {
  $('endForm').hidden = !open; $('endBtn').hidden = open;
}
async function setEnd({ lat, lng, label = null }, { fly = true } = {}) {
  end = { lat, lng, label };
  askEnd(true);
  endMarker.setLngLat([lng, lat]).addTo(map);
  if (fly && start) map.fitBounds([[Math.min(lng, start.lng), Math.min(lat, start.lat)], [Math.max(lng, start.lng), Math.max(lat, start.lat)]], { padding: padding(48), duration: ms(700), maxZoom: 15 });
  status();
  preload();
  endField.setLabel(label || POINT);
  store.set(END, end);
  if (label) return;
  const mine = end, found = await reverse(lat, lng);
  if (found && end === mine) { end.label = found; endField.setLabel(found); store.set(END, end); }
}
function removeEnd() {
  end = null; store.set(END, null);
  endMarker.remove(); endField.setLabel(''); askEnd(false); status(); preload();
}
endMarker.on('dragend', () => { const { lat, lng } = endMarker.getLngLat(); setEnd({ lat, lng }, { fly: false }); });
$('endBtn').onclick = () => { askEnd(true); status(start ? 'Touche la carte pour placer l’arrivée, ou cherche une adresse.' : 'Place d’abord le départ, puis l’arrivée.'); };

const FAR = 9000; // écart maximal entre départ et arrivée (m) : au-delà, le réseau ne tient plus en mémoire
/** Zone de terrain à charger : autour du départ, ou assez large pour contenir départ et arrivée. */
function zone(radius = settings().radius) {
  if (!end) return { center: [start.lat, start.lng], radius };
  const gap = haversine(start.lat, start.lng, end.lat, end.lng);
  if (gap > FAR) throw new Error(`L’arrivée est à ${fmtKm(gap)} km du départ : ${FAR / 1000} km au plus.`);
  return { center: [(start.lat + end.lat) / 2, (start.lng + end.lng) / 2], radius: Math.min(5500, Math.max(radius, gap / 2 + 900)) };
}

map.on('click', (e) => {
  if (getState() === 'setup') {
    if (start && !end && !$('endForm').hidden) setEnd(e.lngLat, { fly: false }); else setStart(e.lngLat, { fly: false });
  } else if (getState() === 'hills') {
    const k = nearestTrace(e.point, hills);
    if (k >= 0) pickHill(k, { frame: false });
  } else if (getState() === 'result') {
    // Toucher une variante grise la sélectionne.
    const best = nearestTrace(e.point, allRoutes(), currentIndex());
    if (best >= 0) show(best);
  }
});
/** Tracé le plus proche d'un point de l'écran (24 px au plus), ou -1. */
function nearestTrace(point, list, skip = -1) {
  let best = -1, bestD = 24;
  list.forEach((r, k) => {
    if (k === skip) return;
    for (let i = 0; i < r.lat.length; i += 2) {
      const p = map.project([r.lon[i], r.lat[i]]), d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < bestD) { bestD = d; best = k; }
    }
  });
  return best;
}

// --- Terrain : préchargé dès que le départ est posé ---------------------------------------------------------------

const STEPS = ['net', 'dem', 'graph', 'search'];
const load = { net: 0, dem: 0 }; // avancement (0 → 1)
function step(name, st, text = '') {
  const li = $('steps').querySelector(`[data-step=${name}]`);
  li.className = st;
  li.querySelector('em').textContent = text;
}
function loadProgress() {
  if (getState() === 'result') return; // dernier parcours rouvert pendant le préchargement
  const p = 0.5 * load.net + 0.4 * load.dem;
  if (getState() === 'search') progress(p * 0.5);
  else { progress(p); status(`Préparation du terrain, ${Math.round(p * 100)} %`); }
}
onTerrain((phase, m) => {
  if (phase === 'begin') {
    load.net = load.dem = 0;
    step('net', 'on'); step('dem', 'on'); step('graph', ''); step('search', '');
    scene?.beginLoad(m.center, m.radius);
  } else if (phase === 'net-start') scene?.setTiles(m.tiles);
  else if (phase === 'net-tile') { load.net = m.done / m.total; step('net', 'on', `${m.done} sur ${m.total}`); scene?.tileDone(m.index, m.lines); }
  else if (phase === 'net-done') step('net', 'done');
  else if (phase === 'dem') { load.dem = Math.max(load.dem, m.f); step('dem', 'on', `${Math.round(load.dem * 100)} %`); }
  else if (phase === 'relief') { scene?.setRelief(m.relief, ms(2200)); if (getState() === 'result') scene?.settle(ms(400)); }
  else if (phase === 'dem-done') step('dem', 'done');
  else if (phase === 'graph') step('graph', 'on');
  else if (phase === 'ready') step('graph', 'done');
  if (phase !== 'ready') loadProgress();
});

let preloadTimer = 0;
const READY = 'Terrain prêt.';
/** La ligne d'état reste toujours occupée : si elle apparaissait et disparaissait, les boutons bougeraient sous le doigt. */
function preload() {
  clearTimeout(preloadTimer);
  if (!start) return;
  try {
    const z = zone(), ready = isReady(z.center, z.radius);
    if (getState() === 'setup') status(ready ? READY : 'Préparation du terrain…');
    if (ready) return;
  } catch (e) { return status(e.message, true); }
  preloadTimer = setTimeout(async () => {
    if (getState() !== 'setup') return;
    try {
      const z = zone();
      if (isReady(z.center, z.radius)) return;
      await mapReady;
      await ensureTerrain(z.center, z.radius);
      if (getState() !== 'setup') return;
      status(READY); progress(null);
      await wait(ms(900));
      if (getState() === 'setup') scene?.settle();
    } catch (e) {
      if (e.name === 'AbortError' || getState() !== 'setup') return;
      progress(null); scene?.hideGround();
      status(navigator.onLine ? e.message : 'Pas de connexion : le terrain de ce départ n’est pas encore dans le téléphone.', true);
    }
  }, 700);
}
onSettings(preload);

// --- Animation de la recherche ----------------------------------------------------------------------------------------

const GHOSTS = 26; // parcours testés gardés à l'écran
let ghosts = [], best = null, bestKey = '';
const traceOf = (c, opts) => scene?.addTrace(c.length / 2, (i) => [c[i * 2], c[i * 2 + 1]], opts);

function addGhost(coords, delay = 0) {
  const t = traceOf(coords, { color: 'ink', width: 1.4, alpha: 0.5 });
  if (!t) return;
  t.draw(ms(700), delay).fade(0.16, ms(1100), delay + 700);
  ghosts.push(t);
  if (ghosts.length > GHOSTS) ghosts.shift().remove(ms(500));
}
function showBest(coords) {
  const key = `${coords.length}:${coords[2]}:${coords[coords.length - 3]}`;
  if (key === bestKey) return;
  bestKey = key;
  best?.remove(ms(450), 200);
  best = traceOf(coords, { color: 'accent', width: 3, order: 1 })?.draw(ms(650));
}
function clearSearch(t = 0) {
  for (const g of [...ghosts, best]) g?.remove(t);
  ghosts = []; best = null; bestKey = '';
}

// --- Génération ----------------------------------------------------------------------------------------------------------

const liveBest = (up) => { $('liveBest').classList.remove('idle'); $('liveBest').textContent = `+${fmtInt(up)}`; };
const BUDGET = 3600; // temps de recherche (ms)
let run = 0;         // identifiant de la génération en cours ; l'incrémenter l'annule

async function generate() {
  if (!start) return status('Choisis d’abord un départ : une adresse, ta position, ou un point sur la carte.', true);
  const s = settings(), my = ++run, off = () => my !== run, at = [start.lat, start.lng];
  let z;
  try { z = zone(s.radius); } catch (e) { return status(e.message, true); }
  savePrefs(); status();
  diag.log(`génération : départ ${at.map((x) => x.toFixed(5))}, ${JSON.stringify(s)}`);
  clearRoutes(); clearSearch(); clearHills();
  $('searchTitle').textContent = 'Chargement du terrain';
  $('liveEvals').textContent = '0'; $('liveBest').textContent = '+0'; $('liveBest').classList.add('idle');
  progress(0);
  setState('search');
  await Promise.race([mapReady, wait(4000)]); // la carte n'est qu'un décor : on n'attend pas plus
  if (off()) return;

  try {
    const ready = isReady(z.center, z.radius);
    // Toute la zone à l'écran : on voit les tuiles arriver, puis le relief se dévoiler.
    map.fitBounds(around(z.center, z.radius * 1.02), { padding: padding(6), duration: ms(800) });
    if (ready) for (const k of ['net', 'dem', 'graph']) step(k, 'done');
    else await ensureTerrain(z.center, z.radius);
    if (off()) return;
    step('search', 'on');
    $('searchTitle').textContent = 'Recherche du meilleur parcours';

    // Terrain déjà prêt : rues et relief se redessinent en accéléré pendant que la recherche
    // tourne déjà ; ses premiers résultats attendent juste la fin de cette ouverture.
    const intro = scene && ready ? ms(1300) : 0;
    if (intro) scene.replay(intro);
    const t0 = performance.now(), late = [];
    const reach = Math.min(Math.max(s.dmax * 320, end ? z.radius * 0.8 : 0), 7000);
    let topUp = 0, opened = false;
    const open = () => {
      if (off() || opened) return;
      opened = true;
      scene?.settle(ms(900), 0.8);
      if (!reduceMotion) map.fitBounds(around(z.center, reach), { padding: padding(6), linear: true, duration: Math.max(1200, BUDGET - (performance.now() - t0) + 400), easing: (t) => t * (2 - t) });
      late.splice(0).forEach(onSearch);
    };
    const onSearch = (p) => {
      if (off()) return;
      if (p.phase === 'search') {
        progress(0.5 + 0.5 * p.progress);
        step('search', 'on', `${Math.round(p.progress * 100)} %`);
        $('liveEvals').textContent = fmtInt(p.evals);
        (p.candidates || []).forEach((c, i) => addGhost(c.coords, i * 40));
        if (p.best) {
          showBest(p.best.coords);
          if (p.best.up > topUp) { topUp = p.best.up; liveBest(topUp); }
        }
      } else if (p.phase === 'climbs-explored') explored = p.candidates;
    };
    let explored = [];
    const opening = wait(intro).then(open);
    const res = await solveRoutes({
      startLatLon: at, mode: s.mode, dmin: s.dmin * 1000, dmax: s.dmax * 1000, reps: s.mode === 'repeat' ? s.reps : 0,
      surface: s.surface, avoidStairs: s.stairs, avoidReuse: s.reuse, avoidSameStreet: s.street, hillCap: s.cap, maxClimbs: s.maxClimbs,
      ...(s.up ? { upTarget: s.up, upTol: s.tol } : {}), ...(end ? { endLatLon: [end.lat, end.lng] } : {}), ...(hill ? { hill: hill.nodes } : {}), budgetMs: BUDGET, seed: (Math.random() * 2 ** 31) | 0,
    }, (p) => { if (opened || p.phase !== 'search') onSearch(p); else late.push(p); if (late.length > 6) late.shift(); });
    await opening;
    if (off()) return;
    // Répétitions de côte : la recherche est instantanée, on montre les côtes comparées.
    if (explored.length && !reduceMotion) {
      for (const [i, c] of explored.entries()) {
        addGhost(c.coords);
        $('liveEvals').textContent = fmtInt(i + 1);
        progress(0.5 + (0.5 * (i + 1)) / explored.length);
        await wait(1500 / explored.length);
        if (off()) return;
      }
    }
    const goal = s.up ? { up: s.up, lo: s.up * (1 - s.tol), hi: s.up * (1 + s.tol), maxKm: s.dmax } : null;
    // Dans l'ordre : ceux qui ne repassent pas au même endroit (si demandé), ceux dans la marge, puis le
    // plus court (objectif dénivelé atteint), le plus proche de l'objectif (manqué) ou le plus de D+.
    const again = (r) => (r.dup > 120 ? 1 : 0);
    const miss = (r) => (goal ? Math.max(0, goal.lo - r.up, r.up - goal.hi) : r.distance < s.dmin * 1000 || r.distance > s.dmax * 1000 ? 1 : 0);
    const routes = res.routes.sort((a, b) => again(a) - again(b) || miss(a) - miss(b) || (goal ? a.distance - b.distance : b.up - a.up));
    if (!routes.length) throw new Error('Aucun parcours trouvé ici. Essaie une autre distance, une autre surface ou un autre départ.');
    diag.log(`résultat : ${routes.map((r) => `${fmtKm(r.distance)} km +${fmtInt(r.up)} m`).join(' | ')} ; ${routes[0].evals ?? '-'} parcours testés en ${Math.round(res.timeMs)} ms`);
    step('search', 'done'); progress(1); liveBest(routes[0].up);
    $('searchTitle').textContent = routes.length > 1 ? `${routes.length} parcours retenus` : 'Parcours retenu';
    for (const q of routes) q.pois = poisAlong(q, currentArea()?.pois);
    setResults(routes, { goal, demSource: currentArea()?.demSource || '', strict: s.reuse && s.mode === 'loop' });
    await eliminate(routes);
    if (off()) return;
    rememberResults(start, end);
    setState('result'); progress(null);
    show(0);
    inviteInstall();
  } catch (e) {
    if (off()) return;
    diag.log(`erreur : ${e.message}`);
    clearSearch(ms(300)); scene?.hideGround();
    progress(null); setState('setup');
    status(navigator.onLine ? e.message : 'Pas de connexion : ce terrain n’est pas encore dans le téléphone.', true);
  }
}

/** Les parcours testés s'éliminent un à un pendant que les parcours retenus se dessinent. */
async function eliminate(routes) {
  if (!scene) return;
  const all = [...ghosts].sort(() => Math.random() - 0.5), gap = Math.min(45, 800 / Math.max(1, all.length));
  all.forEach((g, i) => g.remove(ms(260), ms(80 + i * gap)));
  best?.remove(ms(400), ms(300));
  ghosts = []; best = null; bestKey = '';
  drawVariants(routes, 900, 160);
  if (!reduceMotion) await wait(1350);
}

// --- Parcours sur la carte ---------------------------------------------------------------------------------------------------

let variants = [], route = null, showId = 0;
function drawVariants(routes, t = 0, gap = 0) {
  variants = routes.map((r, k) => scene?.addTrace(r.lat.length, (i) => [r.lat[i], r.lon[i]], { color: 'alt', width: 3, casing: 1.2, order: 2 })?.draw(ms(t), ms(k * gap)));
}
function clearRoutes() {
  chase = null;
  showId++;
  for (const t of [...variants, route]) t?.remove(ms(250));
  variants = []; route = null;
  for (const f of [...flags, ...poiMarkers]) f.remove();
  flags = []; poiMarkers = [];
  cursor.remove();
}

async function showRoute(i) {
  const id = ++showId, r = allRoutes()[i];
  showPois(r.pois, drawPois);
  route?.remove(ms(280)); route = null;
  for (const f of flags) f.remove();
  flags = [];
  variants.forEach((t, k) => t?.fade(k === i ? 0 : 1, ms(350), k === i ? ms(500) : 0));
  frameRoute(ms(750));
  drawProfile(0);
  await wait(ms(320));
  if (id !== showId) return;
  // Le tracé et son profil se dessinent ensemble.
  const T0 = performance.now(), D = ms(1500);
  route = scene?.addTrace(r.lat.length, (k) => [r.lat[k], r.lon[k]], { color: 'accent', width: 5, casing: 2.4, arrows: true, order: 3 })?.draw(D);
  await new Promise((resolve) => {
    const tick = () => {
      if (id !== showId) return resolve();
      const k = D ? Math.min(1, (performance.now() - T0) / D) : 1;
      drawProfile(1 - (1 - k) ** 3);
      if (k < 1) requestAnimationFrame(tick); else resolve();
    };
    tick();
  });
  if (id !== showId) return;
  const tops = r.kind === 'repeat' ? [r.climb] : r.circuit || [];
  flags = tops.map((c) => {
    const el = pin('flag');
    el.append(Object.assign(document.createElement('span'), { textContent: `×${c.reps}` }));
    return new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -8] }).setLngLat([c.top[1], c.top[0]]).addTo(map);
  });
}
function drawPois(list, fresh) {
  markProfile(list);
  for (const m of poiMarkers) m.remove();
  poiMarkers = getState() === 'result' ? list.map((p) => {
    const el = pin(`pin-poi ${p.type}`), tag = document.createElement('span');
    el.innerHTML = p.icon; tag.textContent = p.label; el.append(tag);
    if (p.type === fresh) el.classList.add('fresh');
    el.onclick = (e) => {
      e.stopPropagation(); // ne change pas de variante
      const open = !el.classList.contains('open');
      for (const m of poiMarkers) m.getElement().classList.remove('open');
      el.classList.toggle('open', open);
    };
    return new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map);
  }) : [];
  spread();
}
/**
 * Icône quand il y a la place à l'écran, simple point sinon. L'eau et les toilettes sont espacées
 * séparément : afficher les unes ne fait jamais disparaître les autres. Si deux icônes de types
 * différents tombent au même endroit, la seconde se décale à côté.
 */
function spread() {
  const kept = { water: [], wc: [] }, gap = (q, p) => Math.hypot(q.x - p.x, q.y - p.y);
  const isWc = (m) => m.getElement().classList.contains('wc');
  for (const m of [...poiMarkers].sort((a, b) => isWc(a) - isWc(b))) {
    const type = isWc(m) ? 'wc' : 'water', other = kept[isWc(m) ? 'water' : 'wc'], p = map.project(m.getLngLat());
    const at = kept[type].every((q) => gap(q, p) > 46) ? [[0, 0], [24, 0], [-24, 0], [0, -24], [0, 24]].find(([x, y]) => other.every((q) => gap(q, { x: p.x + x, y: p.y + y }) >= 23)) : null;
    if (at) kept[type].push({ x: p.x + at[0], y: p.y + at[1] });
    m.setOffset(at || [0, 0]);
    m.getElement().classList.toggle('small', !at);
  }
}
map.on('zoomend', spread);
const frameRoute = (t) => { const r = currentRoute(); layout(); if (r) map.fitBounds(boundsOf(r), { padding: padding(34), duration: t, maxZoom: 16.5 }); };

initResults({ colors: { ...T, rule: '#E6E6E9' }, onShow: showRoute, onHover: moveCursor });
onSheetSettle(() => { if (getState() === 'result') frameRoute(ms(450)); });

// --- Côtes du coin -------------------------------------------------------------------------------------------------------------

let hills = [], hillTraces = [], hillOn = -1;
function clearHills() {
  for (const t of hillTraces) t?.remove(ms(250));
  hillTraces = []; hills = []; hillOn = -1;
}
async function openHills() {
  if (!start) return status('Choisis d’abord un départ : une adresse, ta position, ou un point sur la carte.', true);
  const s = settings(), my = ++run, off = () => my !== run;
  let z;
  try { z = zone(Math.max(3000, s.radius)); } catch (e) { return status(e.message, true); }
  clearHills(); $('hillList').replaceChildren(); $('hillGo').setAttribute('aria-disabled', 'true');
  $('hillsNote').textContent = 'Recherche des plus belles montées autour du départ…';
  setState('hills');
  try {
    await mapReady;
    await ensureTerrain(z.center, z.radius);
    if (off()) return;
    status(); progress(null);
    const found = await findHills({ startLatLon: [start.lat, start.lng], surface: s.surface, avoidStairs: s.stairs, radius: Math.min(z.radius, 4000) });
    if (off()) return;
    if (!found.length) { $('hillsNote').textContent = 'Pas de vraie côte à moins de 4 km d’ici. Essaie un autre départ.'; scene?.settle(ms(400)); return; }
    hills = found;
    $('hillsNote').textContent = 'Touche une côte : la sortie sera construite autour, avec tes réglages.';
    renderHills(hills, (i) => pickHill(i));
    layout();
    scene?.settle(ms(500), 0.8);
    hillTraces = hills.map((h, i) => scene?.addTrace(h.lat.length, (k) => [h.lat[k], h.lon[k]], { color: 'ink', width: 4, casing: 1.5, order: 2 })?.draw(ms(700), ms(i * 60)));
    const all = { lat: hills.flatMap((h) => [...h.lat, start.lat]), lon: hills.flatMap((h) => [...h.lon, start.lng]) };
    map.fitBounds(boundsOf(all), { padding: padding(24), duration: ms(800) });
  } catch (e) {
    if (off()) return;
    if (e.name === 'AbortError') return backToSetup();
    progress(null); setState('setup');
    status(navigator.onLine ? e.message : 'Pas de connexion : ce terrain n’est pas encore dans le téléphone.', true);
  }
}
function pickHill(i, { frame = true } = {}) {
  const h = hills[i], old = hillOn;
  hillOn = i; showMap(); markHill(i);
  $('hillGo').setAttribute('aria-disabled', 'false');
  const redraw = (k, on) => {
    if (k < 0) return;
    hillTraces[k]?.remove(ms(200));
    const q = hills[k];
    hillTraces[k] = scene?.addTrace(q.lat.length, (j) => [q.lat[j], q.lon[j]], on ? { color: 'accent', width: 6, casing: 2.4, arrows: true, order: 3 } : { color: 'ink', width: 4, casing: 1.5, order: 2 })?.draw(ms(on ? 600 : 0));
  };
  if (old !== i) { redraw(old, false); redraw(i, true); }
  if (frame) map.fitBounds(boundsOf(h), { padding: padding(56), duration: ms(700), maxZoom: 15.5 });
}
function setHill(h) {
  hill = h;
  $('hillPick').hidden = !h;
  if (h) $('hillPick').querySelector('b').textContent = hillName(h);
}
$('hillsBtn').onclick = openHills;
$('hillsBack').onclick = () => backToSetup();
$('hillGo').onclick = () => { if (hillOn < 0) return; setHill(hills[hillOn]); generate(); };
$('hillClear').onclick = () => setHill(null);

function backToSetup(message = '') {
  run++;
  clearRoutes(); clearHills(); clearSearch(ms(250)); progress(null);
  scene?.settle(ms(400));
  setState('setup');
  if (message) status(message); else preload();
  if (start) flyTo([start.lng, start.lat], 14.5, 600);
}
$('go').onclick = generate;
$('again').onclick = generate;
$('edit').onclick = () => backToSetup();
$('cancel').onclick = () => { diag.log('génération annulée'); backToSetup(); };

// --- Partage -------------------------------------------------------------------------------------------------------------------------

let shareFile = null;
$('share').onclick = async () => {
  const r = currentRoute(), box = $('shareBox');
  if (!r) return;
  shareFile = null; $('shareImg').removeAttribute('src'); $('sharePic').setAttribute('aria-disabled', 'true');
  box.showModal();
  const cv = await poster(r, T, { relief: scene?.ground.relief, frame: scene?.frame });
  // Prête avant l'appui : iOS n'ouvre le menu de partage que dans la foulée du geste.
  const blob = await new Promise((ok) => cv.toBlob(ok, 'image/png'));
  shareFile = new File([blob], `dre-${(r.distance / 1000).toFixed(1)}km-${Math.round(r.up)}m.png`, { type: 'image/png' });
  $('shareImg').src = URL.createObjectURL(blob);
  $('sharePic').setAttribute('aria-disabled', 'false');
};
$('shareImg').onload = () => setTimeout(() => URL.revokeObjectURL($('shareImg').src), 1000);
$('shareClose').onclick = () => $('shareBox').close();
$('shareBox').onclick = (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); };
/** Menu de partage du téléphone ; sinon `other`. */
async function send(data, other) {
  if (navigator.canShare?.(data)) {
    try { await navigator.share(data); $('shareBox').close(); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  await other();
}
$('shareLink').onclick = () => {
  const r = currentRoute(), url = shareUrl(r);
  return send({ title: 'Dré', text: `${fmtKm(r.distance)} km, +${fmtInt(r.up)} m de D+`, url }, async () => {
    try { await navigator.clipboard.writeText(url); toast('Lien copié.'); } catch { toast('Impossible de copier le lien sur cet appareil.'); }
    $('shareBox').close();
  });
};
$('sharePic').onclick = () => shareFile && send({ files: [shareFile] }, () => saveFile(shareFile, shareFile.name, 'image/png'));

// --- Ouverture -----------------------------------------------------------------------------------------------------------------------

/** Affiche des parcours déjà calculés (dernier parcours, ou reçu par un lien). */
async function reopen(routes, context, from, to) {
  await mapReady;
  run++; clearRoutes(); clearHills();
  start = from; end = to || null;
  startMarker.setLngLat([start.lng, start.lat]).addTo(map);
  startField.setLabel(start.label || POINT);
  $('go').setAttribute('aria-disabled', 'false'); $('lastRoute').hidden = true;
  if (end) { endMarker.setLngLat([end.lng, end.lat]).addTo(map); endField.setLabel(end.label || POINT); } else endMarker.remove();
  askEnd(!!end);
  scene?.setCenter([start.lat, start.lng]);
  setResults(routes, context);
  setState('result'); progress(null); status();
  scene?.settle(ms(300));
  drawVariants(routes);
  show(0);
}
async function openShared(r) {
  const n = r.lat.length - 1, from = { lat: r.lat[0], lng: r.lon[0], label: null }, to = { lat: r.lat[n], lng: r.lon[n], label: null };
  history.replaceState(null, '', location.pathname + location.search); // recharger la page rouvre l'appli, pas le lien
  diag.log('parcours reçu par un lien');
  await reopen([r], { goal: null, demSource: '', shared: true }, from, haversine(from.lat, from.lng, to.lat, to.lng) > 80 ? to : null);
  const label = await reverse(from.lat, from.lng);
  if (label && start === from) { from.label = label; startField.setLabel(label); }
}
addEventListener('hashchange', () => { const r = sharedRoute(); if (r) openShared(r); });

const last = lastResults();
if (last?.routes?.length) {
  const r = last.routes[0], btn = $('lastRoute');
  btn.querySelector('b').textContent = `+${fmtInt(r.up)} m, ${fmtKm(r.distance)} km`;
  btn.hidden = false;
  btn.onclick = () => reopen(last.routes, last.context, last.start, last.end);
}
if (end) { endMarker.setLngLat([end.lng, end.lat]).addTo(map); endField.setLabel(end.label || POINT); }
askEnd(!!end);
setState('setup'); progress(null);
if (start) {
  startMarker.setLngLat([start.lng, start.lat]).addTo(map);
  startField.setLabel(start.label || POINT);
  map.jumpTo({ center: [start.lng, start.lat], zoom: 14.5 });
  flyTo([start.lng, start.lat], 14.5, 0);
  if (!shared) mapReady.then(preload);
} else {
  $('go').setAttribute('aria-disabled', 'true');
  status('Touche la carte pour placer le départ, ou cherche une adresse.');
}
if (shared) openShared(shared);
else if (location.hash.startsWith('#p=')) status('Ce lien de parcours est incomplet. Demande à le recevoir de nouveau.', true);
// L'écran de lancement s'efface quand la carte est prête et le logo posé (4 s au plus sur un réseau lent).
const intro = Promise.all($('launch').getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))).then((all) => wait(all.length ? 420 : 0));
Promise.race([Promise.all([mapDrawn, document.fonts.ready, intro]), wait(4000)]).then(() => {
  $('launch').classList.add('done');
  diag.log(`prête en ${Math.round(performance.now())} ms`);
});
initPwa();
globalThis.indexedDB?.deleteDatabase('dplus-cache'); // cache des versions précédentes, remplacé par le service worker
