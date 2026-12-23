// Génère les icônes et les écrans de lancement iOS : `NODE_PATH=$(npm root -g) node tools/icons.cjs`
// (Playwright requis). À relancer seulement si le dessin change.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..'), out = (f) => path.join(root, 'assets', f);

const { COLORS: C, PEAK, WORD, svg } = require('./logo.cjs');
// scale : part de l'icône occupée par le symbole (les icônes « maskable » peuvent être rognées en cercle)
const icon = (scale, r = 0) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${r}" fill="${C.ink}"/><path fill="${C.white}" transform="translate(256 252) scale(${scale}) translate(-212 -197)" d="${PEAK.paths.join('')}"/></svg>`;

// iPhone et iPad, portrait : [largeur, hauteur, densité]
const SCREENS = [[375, 667, 2], [375, 812, 3], [390, 844, 3], [393, 852, 3], [402, 874, 3], [414, 896, 2], [414, 896, 3], [420, 912, 3], [428, 926, 3], [430, 932, 3], [440, 956, 3], [820, 1180, 2], [834, 1194, 2], [1024, 1366, 2]];

(async () => {
  const b = await chromium.launch();
  const shot = async (html, w, h, dpr, file) => {
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
    await p.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:#F6F6F4">${html}</body>`);
    await p.screenshot({ path: out(file) });
    await p.close();
  };
  const full = (svg) => svg.replace('<svg ', '<svg style="width:100vw;height:100vh;display:block" ');
  await shot(full(icon(0.86)), 192, 192, 1, 'icons/icon-192.png');
  await shot(full(icon(0.86)), 512, 512, 1, 'icons/icon-512.png');
  await shot(full(icon(0.7)), 512, 512, 1, 'icons/maskable-512.png');
  await shot(full(icon(0.86)), 180, 180, 1, 'icons/apple-touch-icon.png');
  fs.writeFileSync(out('icons/favicon.svg'), icon(1, 112));
  const links = [];
  for (const [w, h, d] of SCREENS) {
    const f = `splash/${w}x${h}@${d}.png`;
    // Fond seul : c'est exactement la première image de l'animation, donc rien ne peut sauter
    await shot('', w, h, d, f);
    links.push(`  <link rel="apple-touch-startup-image" href="assets/${f}" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${d}) and (orientation: portrait)">\n`);
  }
  await b.close();
  // Tracés recopiés dans index.html : écran de lancement (une pièce par élément, pour que chacune
  // soit animée par le GPU) et nom dans le panneau
  const launch = `    <div class="peak" aria-hidden="true">${PEAK.paths.map((d, i) => svg({ box: PEAK.box, path: d }, ` style="--i:${i}"`)).join('')}</div>\n`
    + `    <div class="name" aria-hidden="true">${svg(WORD)}</div>\n`;
  const lockup = `      <span class="wordmark" role="img" aria-label="Dré">${svg(PEAK)}${svg(WORD)}</span>\n`;
  const html = path.join(root, 'index.html');
  let s = fs.readFileSync(html, 'utf8');
  for (const [tag, body] of [['splash', links.join('')], ['lancement', launch], ['nom', lockup]]) {
    const i = s.indexOf('\n', s.indexOf(`${tag}:début`)) + 1, j = s.lastIndexOf('\n', s.indexOf(`${tag}:fin`)) + 1;
    if (!i || !j) throw new Error(`repère ${tag} introuvable`);
    s = s.slice(0, i) + body + s.slice(j);
  }
  fs.writeFileSync(html, s);
})();
