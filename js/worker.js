// Worker unique : téléchargement et préparation du terrain, puis recherche de parcours.
// Tout reste ici (réseau, altitudes, graphe) : la page ne reçoit que de quoi afficher.
//
// Messages reçus : { id, type: 'load', center, radius } · { id, type: 'solve', params }
//                · { id, type: 'hills', params }
// Messages émis  : { id, type: 'progress', phase, … } puis { id, type: 'done' | 'error', … }
import { buildGraph } from './graph.js';
import { bboxAround, localFrame } from './geo.js';
import { loadNetwork } from './ofmnet.js';
import { loadTerrarium, loadIgn, makeSampler, inFrance, reliefGrid } from './elevation.js';
import { solve, listHills } from './router.js';

let graph = null;
let loading = null; // AbortController de la zone en cours de chargement

async function load({ id, center, radius }) {
  loading?.abort();
  const ctrl = loading = new AbortController(), { signal } = ctrl;
  const post = (phase, data = {}, transfer = []) => { if (!signal.aborted) self.postMessage({ id, type: 'progress', phase, ...data }, transfer); };
  const log = (msg) => post('log', { msg });
  const t0 = performance.now(), took = (t) => `${((performance.now() - t) / 1000).toFixed(1)} s`;
  // Un peu plus large que le disque : les rues qui en sortent ont encore leur altitude.
  const bbox = bboxAround(center[0], center[1], radius * 1.04);

  const net = async () => {
    const res = await loadNetwork(center, radius, {
      signal,
      onStart: (m) => post('net-start', m),
      onTile: ({ lines, ...m }) => post('net-tile', { ...m, lines }, [lines.buffer]),
    });
    log(`réseau : ${res.tiles} tuiles, ${res.elements.length} voies en ${took(t0)}`);
    post('net-done');
    return res;
  };
  const dem = async () => {
    const fr = inFrance(bbox);
    // En France, Terrarium ne sert que de repère et de repli : une résolution plus légère suffit.
    const ter = await loadTerrarium(bbox, { signal, maxTiles: fr ? 25 : 64, onProgress: (f) => post('dem', { f: fr ? f * 0.4 : f }) });
    log(`relief mondial en ${took(t0)}`);
    const relief = reliefGrid(ter, localFrame(center));
    post('relief', { relief }, [relief.data.buffer]);
    if (fr) {
      const ign = await loadIgn(bbox, ter, { signal, log, onProgress: (f) => post('dem', { f: 0.4 + 0.6 * f }) });
      log(ign ? `altitudes IGN en ${took(t0)}` : 'altitudes IGN indisponibles : relief mondial utilisé');
      if (ign) { post('dem-done'); return { grid: ign, source: 'IGN RGE ALTI' }; }
    }
    post('dem-done');
    return { grid: ter, source: 'Terrarium (SRTM)' };
  };

  graph = null; // libère l'ancienne zone avant de charger la nouvelle (mémoire du téléphone)
  const [n, d] = await Promise.all([net(), dem()]).catch((e) => { ctrl.abort(); throw e; });
  if (signal.aborted) throw new DOMException('Zone remplacée', 'AbortError');
  post('graph');
  const t = performance.now();
  const g = buildGraph(n.elements, makeSampler(d.grid), center);
  if (!g.N) throw new Error('Aucune voie praticable dans cette zone.');
  graph = g;
  if (loading === ctrl) loading = null;
  return { nodes: g.N, edges: g.M, ms: performance.now() - t, demSource: d.source, pois: n.pois };
}

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') self.postMessage({ id: m.id, type: 'done', ...await load(m) });
    else if (m.type === 'hills') {
      if (!graph) throw new Error('Le terrain n’est pas chargé. Réessaie.');
      self.postMessage({ id: m.id, type: 'done', result: listHills(graph, m.params) });
    } else if (m.type === 'solve') {
      if (!graph) throw new Error('Le terrain n’est pas chargé. Réessaie.');
      const result = solve(graph, m.params, (p) => self.postMessage({ id: m.id, type: 'progress', ...p }));
      self.postMessage({ id: m.id, type: 'done', result });
    }
  } catch (e) {
    self.postMessage({ id: m.id, type: 'error', name: e.name, message: e.message || String(e) });
  }
};
