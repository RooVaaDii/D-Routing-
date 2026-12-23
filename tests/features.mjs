// Côte imposée, arrivée ailleurs et tunnels, sur un vrai terrain : `node tests/features.mjs lyon`
import { solve, listHills } from '../js/router.js';
import { terrain } from './terrain.mjs';
const name = process.argv[2] || 'lyon', { graph: g, center } = await terrain(name);
const END = { dulong: [48.88, 2.3553], lyon: [45.7606, 4.8596], montmorency: [48.972, 2.308], brest: [48.4075, -4.46] }[name];
let bad = 0;
const check = (ok, msg) => { console.log(`${ok ? '  ok    ' : '  ÉCHEC '} ${msg}`); if (!ok) bad++; };
const base = { startLatLon: center, mode: 'loop', dmin: 11400, dmax: 12600, budgetMs: 2000, seed: 1 };

const hills = listHills(g, { startLatLon: center });
check(hills.length >= 6, `${hills.length} côtes : ${hills.slice(0, 4).map((h) => `${h.name} (${Math.round(h.length)} m, +${Math.round(h.gain)})`).join(', ')}`);
check(!hills.some((h) => /tunnel/i.test(h.name || '')), 'aucun tunnel pris pour une côte');
const h = hills[2], r = solve(g, { ...base, hill: h.nodes }).routes[0];
const seen = (la, lo) => r.lat.some((x, i) => Math.abs(x - la) < 2e-5 && Math.abs(r.lon[i] - lo) < 3e-5);
let hit = 0; for (let i = 0; i < h.nodes.length; i += 2) hit += seen(h.nodes[i], h.nodes[i + 1]);
check(hit === h.nodes.length / 2 && r.distance <= 12600, `${h.name} est dans le parcours (${(r.distance / 1000).toFixed(1)} km, +${Math.round(r.up)} m)`);
const rep = solve(g, { ...base, mode: 'repeat', hill: h.nodes }).routes;
check(rep.length === 1 && rep[0].climb.name === h.name, `répétée ${rep[0].climb.reps} fois`);
for (const mode of ['loop', 'repeat']) {
  const q = solve(g, { ...base, mode, endLatLon: END }).routes[0], n = q.lat.length - 1;
  const off = Math.hypot((q.lat[n] - END[0]) * 111000, (q.lon[n] - END[1]) * 73000);
  check(off < 80 && q.distance <= 12600, `arrivée ailleurs, ${mode} : ${(q.distance / 1000).toFixed(1)} km, +${Math.round(q.up)} m, à ${Math.round(off)} m du point demandé`);
}
let msg = ''; try { solve(g, { ...base, dmin: 1500, dmax: 1700, endLatLon: END }); } catch (e) { msg = e.message; }
check(/arrivée/.test(msg), `trop court → « ${msg} »`);
process.exit(bad ? 1 : 0);
