// À lancer avant chaque publication : `node tools/release.mjs`
// Calcule l'empreinte de tous les fichiers de l'appli, l'inscrit dans sw.js (c'est ce qui
// déclenche la mise à jour chez les utilisateurs) et met à jour les préchargements d'index.html.
// `--check` : vérifie seulement, code de sortie 1 si une publication a été oubliée.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const root = path.resolve(import.meta.dirname, '..'), check = process.argv.includes('--check');
const read = (f) => fs.readFileSync(path.join(root, f));
const between = (text, tag, body, [open, close]) => {
  const a = `${open}${tag}:début`, i = text.indexOf(a), start = text.indexOf('\n', i) + 1, end = text.lastIndexOf('\n', text.indexOf(`${tag}:fin`)) + 1;
  if (i < 0 || !end) throw new Error(`repère ${tag} introuvable`);
  return text.slice(0, start) + body + text.slice(end);
};
const ls = (dir) => fs.readdirSync(path.join(root, dir)).map((f) => `${dir}/${f}`);

// Modules chargés par la page elle-même (les workers se chargent à part).
const graph = (f, seen = new Set()) => {
  if (seen.has(f)) return seen;
  seen.add(f);
  if (!f.startsWith('vendor/')) for (const m of read(f).toString().matchAll(/^import .*?from '(\.[^']+)';/gm)) graph(path.posix.join(path.posix.dirname(f), m[1]), seen);
  return seen;
};
const modules = [...graph('js/app.js')].concat('vendor/maplibre/maplibre-gl-shared.mjs');
const index = between(read('index.html').toString(), 'modules', modules.map((m) => `  <link rel="modulepreload" href="${m}">\n`).join(''), ['<!-- ']);

const files = ['index.html', 'style.css', 'manifest.webmanifest', 'assets/archivo.woff2', 'assets/anybody.woff2', ...ls('js').filter((f) => f.endsWith('.js')),
  ...ls('vendor/maplibre').filter((f) => /\.(mjs|css)$/.test(f)), ...ls('vendor/mvt').filter((f) => f.endsWith('.js')),
  ...ls('assets/icons').filter((f) => /favicon|icon-192|apple/.test(f))].sort();
const h = crypto.createHash('sha256');
for (const f of files) h.update(f).update(f === 'index.html' ? index : read(f));
const sw0 = read('sw.js').toString();
h.update(sw0.replace(/\/\* release:début[\s\S]*release:fin \*\//, ''));
const version = h.digest('hex').slice(0, 10);
const sw = between(sw0, 'release', `const VERSION = '${version}';\nconst SHELL = ${JSON.stringify(files, null, 2).replaceAll('"', "'")};\n`, ['/* ']);

const stale = sw !== sw0 || index !== read('index.html').toString();
if (check) { console.log(stale ? 'À publier : lance `node tools/release.mjs`.' : `À jour (${version}).`); process.exit(stale ? 1 : 0); }
fs.writeFileSync(path.join(root, 'index.html'), index);
fs.writeFileSync(path.join(root, 'sw.js'), sw);
console.log(`Version ${version}, ${files.length} fichiers, ${(files.reduce((n, f) => n + read(f).length, 0) / 1e6).toFixed(2)} Mo`);
