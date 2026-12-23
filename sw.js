// Service worker : l'appli s'ouvre instantanément et hors connexion.
// - Appli : tous ses fichiers sont mis en cache d'un bloc à l'installation d'une version ; une
//   nouvelle version se prépare en arrière-plan puis remplace l'ancienne d'un coup (js/pwa.js).
//   Le bloc ci-dessous est écrit par `node tools/release.mjs`, à lancer avant chaque publication.
// - Tuiles de carte et altitudes : cache d'abord, les plus anciennes sont retirées au-delà d'un
//   plafond.

/* release:début */
const VERSION = 'a67d0858ea';
const SHELL = [
  'assets/anybody.woff2',
  'assets/archivo.woff2',
  'assets/icons/apple-touch-icon.png',
  'assets/icons/favicon.svg',
  'assets/icons/icon-192.png',
  'index.html',
  'js/app.js',
  'js/controls.js',
  'js/diag.js',
  'js/elevation.js',
  'js/geo.js',
  'js/gpx.js',
  'js/graph.js',
  'js/hills.js',
  'js/map.js',
  'js/ofmnet.js',
  'js/place.js',
  'js/pois.js',
  'js/profile.js',
  'js/pwa.js',
  'js/results.js',
  'js/router.js',
  'js/scene.js',
  'js/share.js',
  'js/sheet.js',
  'js/terrain.js',
  'js/util.js',
  'js/worker.js',
  'manifest.webmanifest',
  'style.css',
  'vendor/maplibre/maplibre-gl-shared.mjs',
  'vendor/maplibre/maplibre-gl-worker.mjs',
  'vendor/maplibre/maplibre-gl.css',
  'vendor/maplibre/maplibre-gl.mjs',
  'vendor/mvt/pbf.js',
  'vendor/mvt/point-geometry.js',
  'vendor/mvt/vector-tile.js'
];
/* release:fin */

const APP = `dplus-app-${VERSION}`, TILES = 'dplus-tiles-v3', DEM = 'dplus-dem-v1', META = 'dplus-meta-v1';
const LIMITS = { [TILES]: 700, [DEM]: 600 };
const stats = { tiles: { cache: 0, net: 0, err: 0 }, dem: { cache: 0, net: 0, err: 0 }, app: { cache: 0, net: 0, err: 0 } };

self.addEventListener('install', (e) => e.waitUntil((async () => {
  const cache = await caches.open(APP);
  // ?v= contourne les copies intermédiaires : jamais de mélange entre deux versions.
  await Promise.all(SHELL.map(async (f) => {
    const r = await fetch(`${f}?v=${VERSION}`, { cache: 'reload' });
    if (!r.ok) throw new Error(`${f} : HTTP ${r.status}`);
    await cache.put(new URL(f, self.registration.scope), r);
  }));
})()));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (![APP, TILES, DEM, META].includes(k)) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('message', (e) => {
  if (e.data?.type === 'activate') self.skipWaiting();
  if (e.data?.type === 'stats' && e.ports[0]) e.waitUntil((async () => {
    const sizes = {};
    for (const name of [TILES, DEM]) sizes[name] = (await (await caches.open(name)).keys()).length;
    e.ports[0].postMessage({ stats, sizes, version: VERSION });
  })());
});

self.addEventListener('fetch', (e) => {
  const { request: req } = e, url = new URL(req.url);
  if (req.method !== 'GET') return;
  if (url.origin === self.location.origin) {
    if (SHELL.length) e.respondWith(shell(req, url));
  } else if (url.host === 'tiles.openfreemap.org') {
    if (/\.pbf$/.test(url.pathname)) {
      // Les tuiles sont datées et republiées chaque semaine : on garde la même tout le mois.
      const key = url.href.replace(/(\/planet\/\d{6})[^/]*/, '$1');
      e.respondWith(cacheFirst(e, key, url.href, TILES, stats.tiles));
    } else e.respondWith(networkFirst(req));
  } else if (url.pathname.startsWith('/elevation-tiles-prod/')) e.respondWith(cacheFirst(e, url.href, url.href, DEM, stats.dem));
  else if (url.host === 'data.geopf.fr' && url.pathname.startsWith('/wms-r')) {
    // _r : copie d'une demande trop lente (js/elevation.js), même contenu.
    e.respondWith(cacheFirst(e, url.href.replace(/&_r=\d/, ''), url.href, DEM, stats.dem, (r) => /bil/.test(r.headers.get('content-type'))));
  }
});

async function shell(req, url) {
  const cache = await caches.open(APP);
  const hit = await cache.match(req.mode === 'navigate' ? new URL('index.html', self.registration.scope) : url.origin + url.pathname);
  stats.app[hit ? 'cache' : 'net']++;
  return hit || fetch(req);
}

async function cacheFirst(e, key, url, name, st, valid = () => true) {
  const cache = await caches.open(name), hit = await cache.match(key);
  if (hit) { st.cache++; return hit; }
  try {
    // Requête détachée de la page : une tuile commencée finit en cache même si la carte a bougé.
    const r = await fetch(url, { mode: 'cors', credentials: 'omit' });
    st.net++;
    if (r.status === 200 && valid(r)) e.waitUntil(cache.put(key, r.clone()).then(() => trim(cache, name)).catch(() => {}));
    return r;
  } catch (err) { st.err++; throw err; }
}

/** TileJSON : réseau d'abord, copie en cache après 2,5 s ou hors connexion. */
async function networkFirst(req) {
  const cache = await caches.open(META);
  const net = fetch(req).then((r) => { if (r.ok) cache.put(req.url, r.clone()).catch(() => {}); return r; });
  const saved = () => cache.match(req.url);
  const slow = new Promise((r) => setTimeout(r, 2500)).then(saved).then((hit) => hit || net);
  return Promise.race([net, slow]).catch(async (err) => { const hit = await saved(); if (hit) return hit; throw err; });
}

const puts = {};
async function trim(cache, name) {
  puts[name] = (puts[name] || 0) + 1;
  if (puts[name] % 40) return;
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - LIMITS[name]))) await cache.delete(k);
}
