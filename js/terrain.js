// Dialogue avec le worker : quelle zone est chargée, laquelle le devient, et la recherche.
import { haversine } from './geo.js';
import { diag } from './diag.js';

let worker = null, reqId = 0;
const pending = new Map();
let area = null;    // zone prête dans le worker : { center, radius, demSource }
let loading = null; // zone en cours : { center, radius, promise }
let onPhase = () => {};

/** Reçoit chaque étape du chargement : (phase, données). */
export function onTerrain(fn) { onPhase = fn; }
export const currentArea = () => area;

/** (Re)crée le worker : s'il plante (mémoire du téléphone) ou ne répond plus, on repart propre. */
function start(reason) {
  if (worker) {
    worker.terminate();
    area = loading = null;
    diag.log(`worker redémarré : ${reason}`);
    for (const p of pending.values()) p.reject(new Error(reason));
    pending.clear();
  }
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: m }) => {
    const p = pending.get(m.id);
    if (!p) return;
    p.alive();
    if (m.type === 'progress') return p.onProgress(m);
    pending.delete(m.id);
    if (m.type === 'error') p.reject(Object.assign(new Error(m.message), { name: m.name || 'Error' })); else p.resolve(m);
  };
  worker.onerror = (e) => { e.preventDefault?.(); start(`Le calcul s’est arrêté (${e.message || 'mémoire insuffisante'}). Réessaie, ou réduis la distance.`); };
}

/** Appel au worker. `idle` : silence maximal toléré (ms) avant de considérer qu'il est bloqué. */
function call(msg, onProgress, idle, late) {
  if (!worker) start();
  return new Promise((resolve, reject) => {
    const id = ++reqId;
    let timer = 0;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => start(late), idle); };
    const done = (fn) => (x) => { clearTimeout(timer); fn(x); };
    alive();
    pending.set(id, { alive, onProgress, resolve: done(resolve), reject: done(reject) });
    worker.postMessage({ ...msg, id });
  });
}

const covers = (z, c, r) => !!z && haversine(...z.center, ...c) + r <= z.radius;
export const isReady = (center, radius) => covers(area, center, radius);

/** Charge la zone (ou réutilise celle qui la contient déjà). Une nouvelle demande remplace l'ancienne. */
export function ensureTerrain(center, radius) {
  if (covers(area, center, radius)) return Promise.resolve(area);
  if (covers(loading, center, radius)) return loading.promise;
  // Marge : ajuster la distance ou déplacer un peu le départ ne recharge rien.
  const z = { center, radius: Math.ceil((radius * 1.15) / 250) * 250 };
  loading = z; area = null;
  diag.log(`zone demandée : ${(z.radius / 1000).toFixed(2)} km de rayon`);
  onPhase('begin', z);
  z.promise = call({ type: 'load', center, radius: z.radius }, (m) => {
    if (m.phase === 'log') diag.log(m.msg);
    else if (loading === z) onPhase(m.phase, m);
  }, 45000, 'Le terrain ne répond pas. Vérifie ta connexion et réessaie.').then((r) => {
    Object.assign(z, { demSource: r.demSource, pois: r.pois });
    area = z; if (loading === z) loading = null;
    diag.log(`graphe : ${r.nodes} nœuds, ${r.edges} arêtes en ${Math.round(r.ms)} ms`);
    onPhase('ready', z);
    return z;
  }, (e) => { if (loading === z) loading = null; throw e; });
  z.promise.catch(() => {}); // chaque appelant traite l'erreur de son côté
  return z.promise;
}

export const solveRoutes = (params, onProgress) =>
  call({ type: 'solve', params }, onProgress, 30000, 'La recherche ne répond plus. Réessaie.').then((m) => m.result);

/** Les plus belles côtes de la zone chargée. */
export const findHills = (params) =>
  call({ type: 'hills', params }, () => {}, 20000, 'La recherche des côtes ne répond plus. Réessaie.').then((m) => m.result);
