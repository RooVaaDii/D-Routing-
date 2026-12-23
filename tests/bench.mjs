// Qualité et vitesse de la recherche sur de vrais terrains : `node tests/bench.mjs [graines] [ms]`
// Un score moyen plus haut = de meilleurs parcours dans le même temps.
import { solve } from '../js/router.js';
import { terrain, PLACES } from './terrain.mjs';
const seeds = +(process.argv[2] || 2), budgetMs = +(process.argv[3] || 3600);
let tot = 0, n = 0;
for (const name of Object.keys(PLACES)) {
  const { graph, center } = await terrain(name);
  for (const km of [12, 20]) {
    const best = [];
    for (let seed = 1; seed <= seeds; seed++) best.push(solve(graph, { startLatLon: center, mode: 'loop', dmin: km * 950, dmax: km * 1050, budgetMs, seed }).routes[0]);
    const mean = (f) => (best.reduce((a, r) => a + f(r), 0) / seeds).toFixed(0);
    console.log(`${name} ${km} km : score ${mean((r) => r.score)}, D+ ${mean((r) => r.up)} m, ${mean((r) => r.evals)} parcours testés`);
    for (const r of best) { tot += r.score; n++; }
  }
}
console.log(`score moyen ${(tot / n).toFixed(1)}`);
