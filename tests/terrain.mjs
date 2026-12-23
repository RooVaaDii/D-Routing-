// Prépare le terrain d'un lieu réel, comme le fait js/worker.js. Partagé par les tests.
// Les données téléchargées sont gardées dans tests/.cache (ignoré par git).
import fs from 'fs';
import path from 'path';
import v8 from 'v8';
import { buildGraph } from '../js/graph.js';
import { bboxAround } from '../js/geo.js';
import { loadNetwork } from '../js/ofmnet.js';
import { loadTerrarium, loadIgn, makeSampler } from '../js/elevation.js';

export const PLACES = {
  dulong: [48.88487, 2.31655],   // Paris 17e : départ plat, buttes à 2 km
  montmartre: [48.8867, 2.3431], // départ en haut d'une butte : tout commence par une descente
  montmorency: [48.9885, 2.3225], // coteau boisé, sentiers
  brest: [48.392, -4.431],       // port du Moulin Blanc : jetées, bord de mer (altitudes de -75 m signalées)
  lyon: [45.7676, 4.8344],       // Croix-Rousse et Fourvière
};

export async function terrain(name, radius = 4400) {
  const center = PLACES[name], dir = path.join(import.meta.dirname, '.cache'), file = path.join(dir, `${name}-${radius}.bin`);
  let d;
  if (fs.existsSync(file)) d = v8.deserialize(fs.readFileSync(file));
  else {
    const bbox = bboxAround(...center, radius * 1.04);
    const [net, grid] = await Promise.all([
      loadNetwork(center, radius, { onTile() {} }),
      loadTerrarium(bbox, { maxTiles: 25 }).then(async (ter) => (await loadIgn(bbox, ter, { log: console.log })) || ter),
    ]);
    d = { elements: net.elements, grid };
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, v8.serialize(d));
  }
  return { center, graph: buildGraph(d.elements, makeSampler(d.grid), center) };
}

/** Allers-retours visibles sur la carte (m) : le parcours revient sur ses pas, sur la même rue ou juste à côté. */
export function spurs(r, step = 10, wide = 16) {
  const kx = 111320 * Math.cos(r.lat[0] * Math.PI / 180), P = [];
  for (let d = 0, i = 0; d < r.distance; d += step) {
    while (r.dist[i + 1] < d) i++;
    const t = (d - r.dist[i]) / Math.max(1e-6, r.dist[i + 1] - r.dist[i]);
    P.push([(r.lon[i] + (r.lon[i + 1] - r.lon[i]) * t) * kx, (r.lat[i] + (r.lat[i + 1] - r.lat[i]) * t) * 111320]);
  }
  const near = (a, b) => a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) < wide, out = [];
  for (let i = 3; i < P.length - 3; i++) {
    let k = 1;
    while (near(P[i - k], P[i + k]) || near(P[i - k], P[i + k + 1]) || near(P[i - k], P[i + k - 1])) k++;
    if (k > 4) { out.push((k - 1) * step); i += k; } // au moins 40 m aller puis retour
  }
  return out;
}
