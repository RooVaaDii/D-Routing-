// Génère les icônes et les écrans de lancement iOS : `NODE_PATH=$(npm root -g) node tools/icons.cjs`
// (Playwright requis). À relancer seulement si le dessin change.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..'), out = (f) => path.join(root, 'assets', f);

const { COLORS: C, SLOPE, mark, markInner, word } = require('./logo.cjs');
// scale : part de l'icône occupée par le symbole (les icônes « maskable » peuvent être rognées en cercle)
const icon = (scale, r = 0) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${r}" fill="${C.ink}"/><g transform="translate(256 ${256 + 16 * scale}) scale(${scale})">${markInner(C.white)}</g></svg>`;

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
  await shot(full(icon(0.98)), 192, 192, 1, 'icons/icon-192.png');
  await shot(full(icon(0.98)), 512, 512, 1, 'icons/icon-512.png');
  await shot(full(icon(0.8)), 512, 512, 1, 'icons/maskable-512.png');
  await shot(full(icon(0.98)), 180, 180, 1, 'icons/apple-touch-icon.png');
  fs.writeFileSync(out('icons/favicon.svg'), icon(1.12, 112));
  const links = [];
  for (const [w, h, d] of SCREENS) {
    const f = `splash/${w}x${h}@${d}.png`;
    // Première image de l'écran de lancement d'index.html : le galet entier, avant qu'il se fende
    await shot(`<svg viewBox="-160 -160 320 320" width="112" height="112"><circle r="160" fill="${C.ink}"/></svg>`, w, h, d, f);
    links.push(`  <link rel="apple-touch-startup-image" href="assets/${f}" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${d}) and (orientation: portrait)">\n`);
  }
  await b.close();
  // Tracés recopiés dans index.html : écran de lancement (deux moitiés d'écran) et nom dans le panneau
  const w = word(), half = (cls, inner) => `    <div class="half ${cls}"><svg class="mark" viewBox="-160 -160 320 320" aria-hidden="true"><g transform="rotate(${-SLOPE})">${inner}</g></svg>`;
  const launch = `${half('up', `<path class="cap" d="${mark.cap}"/>`)}</div>\n`
    + `${half('down', `<path class="body" d="${mark.body}"/><path class="fill" d="M-${mark.R} 0A${mark.R} ${mark.R} 0 0 1 ${mark.R} 0A${mark.R} ${mark.R} 0 0 1 -${mark.R} 0Z"/>`)}<svg class="name" viewBox="${w.box.join(' ')}" aria-hidden="true">${w.inner}</svg></div>\n`
    + `    <svg class="mark whole" viewBox="-160 -160 320 320" aria-hidden="true"><circle r="${mark.R}"/></svg>\n`;
  const lockup = `      <span class="wordmark" role="img" aria-label="Dré"><svg viewBox="${mark.box.join(' ')}">${markInner('currentColor')}</svg><svg viewBox="${w.box.join(' ')}">${w.inner.replaceAll('dre-e', 'dre-e2')}</svg></span>\n`;
  const html = path.join(root, 'index.html');
  let s = fs.readFileSync(html, 'utf8');
  for (const [tag, body] of [['splash', links.join('')], ['lancement', launch], ['nom', lockup]]) {
    const i = s.indexOf('\n', s.indexOf(`${tag}:début`)) + 1, j = s.lastIndexOf('\n', s.indexOf(`${tag}:fin`)) + 1;
    if (!i || !j) throw new Error(`repère ${tag} introuvable`);
    s = s.slice(0, i) + body + s.slice(j);
  }
  fs.writeFileSync(html, s);
})();
