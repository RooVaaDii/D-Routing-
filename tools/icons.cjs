// Génère les icônes et les écrans de lancement iOS : `NODE_PATH=$(npm root -g) node tools/icons.cjs`
// (Playwright requis). À relancer seulement si le dessin change.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..'), out = (f) => path.join(root, 'assets', f);

const RINGS = ['M156 106H262A150 150 0 0 1 262 406H156Q112 406 112 362V150Q112 106 156 106Z',
  'M171.2 144H262A112 112 0 0 1 262 368H171.2Q150 368 150 346.8V165.2Q150 144 171.2 144Z',
  'M192 182H262A74 74 0 0 1 262 330H192Q188 330 188 326V186Q188 182 192 182Z'];
const mark = (line, plus, w = 19) => `<g fill="none" stroke="${line}" stroke-width="${w}" stroke-linejoin="round">${RINGS.map((d) => `<path d="${d}"/>`).join('')}</g><path d="M218 256H302M260 214V298" stroke="${plus}" stroke-width="26" fill="none"/>`;
// scale : place prise par le dessin (les icônes « maskable » peuvent être rognées en cercle)
const icon = (scale, r = 0) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${r}" fill="#FF4D17"/><g transform="translate(256 256) scale(${scale}) translate(-262 -256)">${mark('#fff', '#fff')}</g></svg>`;
// Petite taille : deux courbes suffisent
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#FF4D17"/><g transform="translate(256 256) scale(1.18) translate(-262 -256)" fill="none" stroke="#fff"><path stroke-width="34" d="${RINGS[0]}"/><path stroke-width="40" d="M202 256H306M254 204V308"/></g></svg>`;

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
  await shot(full(icon(1)), 192, 192, 1, 'icons/icon-192.png');
  await shot(full(icon(1)), 512, 512, 1, 'icons/icon-512.png');
  await shot(full(icon(0.84)), 512, 512, 1, 'icons/maskable-512.png');
  await shot(full(icon(1)), 180, 180, 1, 'icons/apple-touch-icon.png');
  fs.writeFileSync(out('icons/favicon.svg'), favicon);
  const links = [];
  for (const [w, h, d] of SCREENS) {
    const f = `splash/${w}x${h}@${d}.png`;
    // Même dessin, même place que l'écran de lancement d'index.html avant son animation : fond seul + courbes pâles
    await shot(`<svg viewBox="0 0 512 512" width="132" height="132" style="overflow:visible"><g opacity=".1">${mark('#111214', '#111214', 18)}</g></svg>`, w, h, d, f);
    links.push(`  <link rel="apple-touch-startup-image" href="assets/${f}" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${d}) and (orientation: portrait)">\n`);
  }
  await b.close();
  const html = path.join(root, 'index.html'), s = fs.readFileSync(html, 'utf8');
  const i = s.indexOf('\n', s.indexOf('splash:début')) + 1, j = s.lastIndexOf('\n', s.indexOf('splash:fin')) + 1;
  fs.writeFileSync(html, s.slice(0, i) + links.join('') + s.slice(j));
})();
