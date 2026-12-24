// Vérifie sur un vrai terrain que les réglages sont respectés : `node tests/places.mjs dulong`
import { solve, listHills } from '../js/router.js';
import { mainClimbs } from '../js/graph.js';
import { terrain, spurs, repeats } from './terrain.mjs';
const name = process.argv[2] || 'dulong', { graph: g, center } = await terrain(name);
let bad = 0;
const check = (ok, msg) => { if (!ok) { bad++; console.log(`   ÉCHEC ${msg}`); } };
const back = (r) => spurs(r).reduce((a, b) => a + b, 0);
const KM = name === 'laruns' ? 25 : 12; // en montagne, aucune boucle correcte ne tient en 12 km
const base = { startLatLon: center, mode: 'loop', dmin: KM * 950, dmax: KM * 1050, surface: 'mixed', budgetMs: 2000, avoidReuse: true, avoidSameStreet: true, hillCap: 2 };
const run = (label, extra, test) => {
  const routes = [1].flatMap((seed) => {
    const r = solve(g, { ...base, ...extra, seed }).routes;
    check(r.length >= 1, 'aucun parcours');
    if (r[0]) test?.(r[0]);
    return r;
  });
  console.log(`${label} : ${routes.map((x) => `${(x.distance / 1000).toFixed(1)} km +${Math.round(x.up)} (${x.bigClimbs} m., ${back(x)} m ar, répété ${repeats(x)} m)`).join(' | ')}`);
};
const inRange = (r) => check(r.distance >= KM * 950 - 5 && r.distance <= KM * 1050 + 5, `distance ${r.distance | 0}`);
console.log(`${name} : ${g.N} nœuds, composante principale ${Math.round(100 * g.mainSize / g.N)} %   (m. = montées, ar = allers-retours)`);
check(g.mainSize / g.N > 0.9, 'réseau morcelé');
// Aucun de ces lieux n'est sous le niveau de la mer : une rue à -10 m est une donnée fausse.
let low = Infinity; for (const e of g.sEle) low = Math.min(low, e);
console.log(`altitude la plus basse d'une rue : ${low.toFixed(1)} m`); check(low > -5, `rue à ${low.toFixed(0)} m`);
// Trois cols de 1 000 m coupés de descentes de 20 m : trois montées. Trois buttes de 15 m : trois aussi.
const saw = (tops, h, dip) => tops.flatMap(() => [...Array.from({ length: 10 }, (_, i) => [h * i / 10, h * i / 10 + dip * 1.5, h * i / 10 + dip * 0.5]).flat(), h, h / 2, 0]);
check(mainClimbs(saw([1, 2, 3], 1000, 20)).length === 3, 'cols coupés par leurs replats');
check(mainClimbs(saw([1, 2, 3], 15, 0)).length === 3, 'petites buttes oubliées');
// Côtes du coin : des montées entières, ni miettes ni morceaux bout à bout (le sommet de l'une au pied de l'autre).
const hills = listHills(g, { startLatLon: center }), apart = (a, i, b, j) => Math.hypot((a.lat[i] - b.lat[j]) * 111195, (a.lon[i] - b.lon[j]) * 111195 * Math.cos(center[0] * Math.PI / 180));
const cut = hills.flatMap((a) => hills.filter((b) => b !== a && apart(a, a.lat.length - 1, b, 0) < 30).map((b) => `${a.name} puis ${b.name}`));
console.log(`${hills.length} côtes : ${hills.slice(0, 5).map((h) => `${h.name || 'sans nom'} ${Math.round(h.length)} m +${Math.round(h.gain)}`).join(', ')}`);
check(hills.length >= 6, 'trop peu de côtes'); check(!cut.length, `côte en morceaux : ${cut.join(', ')}`);
check(hills.length < 5 || hills.every((h) => h.length >= 300), 'côte de moins de 300 m');
run('par défaut', {}, (r) => { inRange(r); check(back(r) <= 300, `${back(r)} m d’allers-retours`); check(repeats(r) <= 200, `${repeats(r)} m répétés`); });
run('options libres', { avoidReuse: false, avoidSameStreet: false, hillCap: 0 }, inRange);
run('2 montées au plus', { maxClimbs: 2 }, (r) => { inRange(r); check(r.bigClimbs <= 2, `${r.bigClimbs} montées`); });
run('chemins', { surface: 'trail' }, inRange);
run('sans escaliers', { avoidStairs: true }, inRange);
run('répétitions', { mode: 'repeat' }, (r) => check(r.climb.reps >= 2, 'une seule montée'));
run('circuit ×2', { mode: 'repeat', reps: 2 }, (r) => check(r.circuit?.length >= 1, 'pas de côte'));
for (const up of [150, 300]) run(`objectif +${up} m`, { dmin: 1000, dmax: Math.max(4, up / 25) * 1000, upTarget: up, upTol: 0.1 },
  (r) => check(r.up >= up * 0.88 && r.up <= up * 1.12, `D+ ${r.up | 0}`));
// Objectif hors d'atteinte : l'option « ne pas repasser » passe avant le D+ demandé.
run('objectif +1500 m', { dmin: 1000, dmax: 24000, upTarget: 1500, upTol: 0.05, hillCap: 1, budgetMs: 3600 }, (r) => check(repeats(r) <= 350, `${repeats(r)} m répétés`));
console.log(bad ? `${bad} échec(s)` : 'tout est bon'); process.exit(bad ? 1 : 0);
