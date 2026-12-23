// L'appli réelle dans un navigateur, avec les vrais services. Un scénario par processus :
//   python3 -m http.server 8080 --bind 127.0.0.1 &
//   NODE_PATH=$(npm root -g) node tests/app.cjs <phone|desktop|features|share|geo|dulong|pwa|update> [dossier de captures]
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const [, , name, OUT = os.tmpdir()] = process.argv, URL0 = process.env.APP_URL || 'http://127.0.0.1:8080/';
let bad = 0;
const ok = (c, msg) => { console.log(`${c ? '  ok    ' : '  ÉCHEC '} ${msg}`); if (!c) bad++; };

const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const desktop = { viewport: { width: 1280, height: 800 } };

async function open(b, opts, { start, sw } = {}) {
  const ctx = await b.newContext({ locale: 'fr-FR', serviceWorkers: sw ? 'allow' : 'block', acceptDownloads: true, ...opts });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => ok(false, `erreur de page : ${e.message}`));
  await p.addInitScript((s) => { if (s && !localStorage.getItem('dplus-start-v1')) localStorage.setItem('dplus-start-v1', JSON.stringify(s)); }, start);
  await p.goto(URL0);
  await ready(p);
  return { ctx, p, shot: (n) => p.screenshot({ path: path.join(OUT, `${name}-${n}.png`) }) };
}
const ready = (p) => p.waitForFunction(() => document.querySelector('#launch').classList.contains('done'), null, { timeout: 15000 }).then(() => p.waitForTimeout(600));
const state = (p) => p.evaluate(() => document.querySelector('#sheet').dataset.state);
const text = (p, s) => p.textContent(s).then((t) => t.replace(/\s+/g, ' ').trim());
const num = (t) => +t.replace(/[^\d,]/g, '').replace(',', '.');
async function generate(p, btn = '#go') {
  await p.click(btn);
  await p.waitForFunction(() => document.querySelector('#sheet').dataset.state === 'search');
  await p.waitForFunction(() => document.querySelector('#sheet').dataset.state !== 'search', null, { timeout: 60000 });
  await p.waitForTimeout(2300); // tracé du parcours
  if (await state(p) !== 'result') ok(false, `pas de résultat : ${await text(p, '#status')}`);
  return { up: num(await text(p, '#rUp')), km: num(await text(p, '#rDist')) };
}
const pick = (p, n, v) => p.click(`label:has(input[name=${n}][value="${v}"])`, { timeout: 5000 });
const slide = (p, id, v) => p.$eval(id, (el, x) => { el.value = x; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, String(v));

const scenarios = {
  async phone(b) {
    const { p, shot } = await open(b, phone);
    await shot('01-accueil');
    ok(/Touche la carte/.test(await text(p, '#status')), 'première visite : la marche à suivre est affichée');
    const go = await p.locator('#go').boundingBox(); ok(go.y + go.height <= 844, 'bouton Générer visible sans défiler');
    await p.touchscreen.tap(200, 60); await p.waitForTimeout(300); // rien d'autre qu'un départ posé
    await p.tap('#address'); await p.fill('#address', ''); await p.type('#address', '19 rue dulong par', { delay: 25 });
    await p.waitForSelector('#suggestions li', { timeout: 8000 }); await p.waitForTimeout(400); await shot('02-suggestions');
    await p.tap('#suggestions li'); await p.waitForTimeout(1400); await shot('03-chargement');
    ok(/Dulong/.test(await p.inputValue('#address')), `adresse choisie : ${await p.inputValue('#address')}`);
    await p.tap('#options summary'); await p.waitForTimeout(500); await shot('04-options');
    await p.tap('#options summary');
    const r = await generate(p); await shot('05-resultat');
    ok(r.km >= 11.4 && r.km <= 12.6 && r.up > 100, `parcours ${r.km} km, +${r.up} m`);
    const n = await p.locator('#variants button').count(); ok(n === 3, `${n} variantes`);
    await p.tap('#variants button:nth-child(2)'); await p.waitForTimeout(2300); await shot('06-variante');
    // Feuille : tirée vers le bas puis relâchée, elle se range et la carte se recadre.
    const g = await p.locator('#grab').boundingBox(), top = async () => (await p.locator('#sheet').boundingBox()).y, y0 = await top();
    await p.mouse.move(195, g.y + 8); await p.mouse.down(); await p.mouse.move(195, g.y + 200, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(900);
    ok(await top() > y0 + 80, 'feuille réduite au doigt'); await shot('09-reduite');
    // Réduite, elle garde un petit relief qu'on peut faire glisser.
    const mini = await p.locator('#profile').boundingBox(), bar = await p.locator('.foot').boundingBox();
    ok(mini && mini.height > 80 && mini.y + mini.height <= bar.y + 1 && await p.isVisible('#variants'), `petit relief visible en entier (${Math.round(mini?.height)} px)`);
    await p.mouse.move(mini.x + 60, mini.y + 50); await p.mouse.down(); await p.mouse.move(mini.x + 200, mini.y + 50, { steps: 8 }); await p.waitForTimeout(900); await shot('11-reduite-glisser');
    ok(await p.locator('.pin-cursor').count() === 1, 'glisser sur le petit relief montre la position'); await p.mouse.up(); await p.waitForTimeout(700);
    await p.tap('#handle'); await p.waitForTimeout(700); ok(Math.abs(await top() - y0) < 3, 'feuille rouverte d’un toucher');
    const c = await p.locator('#profile').boundingBox();
    await p.mouse.move(c.x + c.width * 0.3, c.y + 40); await p.mouse.down(); await p.mouse.move(c.x + c.width * 0.6, c.y + 40, { steps: 5 }); await shot('07-profil');
    ok(await p.locator('.pin-cursor').count() === 1, 'le profil montre la position sur la carte'); await p.mouse.up();
    // Vrai geste tactile, qui dévie de 60 px à la verticale : le repère reste, et la carte le suit.
    const cdp = await p.context().newCDPSession(p), touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', c.x + 40, c.y + 80);
    for (let i = 1; i <= 25; i++) { await touch('touchMove', c.x + 40 + i * 8, c.y + 80 + Math.min(60, i * 5)); await p.waitForTimeout(30); }
    await p.waitForTimeout(900);
    const tip = await p.evaluate(() => { const r = document.querySelector('.pin-cursor i')?.getBoundingClientRect(); return r && [r.x + r.width / 2, r.bottom]; });
    const sheetTop = await top();
    ok(tip && Math.abs(tip[0] - 195) < 12 && Math.abs(tip[1] - sheetTop / 2 - 24) < 20, `geste dévié : repère gardé et suivi par la carte (${tip?.map(Math.round)})`); await shot('10-suivi');
    await touch('touchEnd'); await p.waitForTimeout(900); ok(await p.locator('.pin-cursor').count() === 0, 'vue d’ensemble au relâchement');
    // Comme sur iPhone, où le partage existe : l'export doit quand même ouvrir le fichier (« Ouvrir dans Suunto »).
    await p.evaluate(() => { navigator.canShare = () => true; navigator.share = async () => { window.shared = true; }; });
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 8000 }), p.tap('#gpx')]);
    const gpx = fs.readFileSync(await dl.path(), 'utf8'); ok((gpx.match(/<trkpt/g) || []).length > 100 && /<ele>/.test(gpx), `GPX : ${dl.suggestedFilename()}`);
    await p.tap('#edit'); await p.waitForTimeout(700); ok(await state(p) === 'setup', 'retour aux réglages');
    await p.route(/tiles\.openfreemap\.org.*pbf/, (r) => setTimeout(() => r.continue().catch(() => {}), 20000)); // réseau très lent : l'appli doit répondre quand même
    await p.reload(); await ready(p);
    ok(await p.isVisible('#lastRoute'), 'dernier parcours proposé à la réouverture');
    await p.tap('#lastRoute'); await p.waitForTimeout(2600); await shot('08-dernier'); ok(await state(p) === 'result', 'dernier parcours rouvert');
  },
  async desktop(b) {
    const { p, shot } = await open(b, { ...desktop, geolocation: { latitude: 48.8867, longitude: 2.3431 }, permissions: ['geolocation'] });
    await p.click('#hereBtn'); await p.waitForTimeout(2500); await shot('01-position');
    ok((await p.inputValue('#address')).length > 5, `adresse trouvée : ${await p.inputValue('#address')}`);
    await p.click('#go'); await p.waitForTimeout(900); await p.click('#cancel'); await p.waitForTimeout(600);
    ok(await state(p) === 'setup', 'annulation');
    await pick(p, 'goal', 'up'); await slide(p, '#up', 250); await pick(p, 'tol', '0.1'); await shot('02-denivele');
    let r = await generate(p); await shot('03-resultat'); ok(r.up >= 224 && r.up <= 276, `objectif +250 m : +${r.up} m, ${r.km} km`);
    await p.click('#edit'); await pick(p, 'goal', 'dist'); await slide(p, '#dist', 8); await pick(p, 'mode', 'repeat'); await p.waitForTimeout(400); await shot('04-cotes');
    r = await generate(p); await shot('05-repetitions'); ok(r.km >= 7 && r.km <= 9 && r.up > 150, `répétitions : ${r.km} km, +${r.up} m`);
    await p.click('#edit'); await p.click('#repsPlus'); await p.click('#repsPlus');
    r = await generate(p); await shot('06-circuit'); ok(r.up > 100 && await p.isVisible('#rClimb'), `circuit : ${r.km} km, +${r.up} m`);
    r = await generate(p, '#again'); ok(r.up > 100, 'chercher d’autres variantes');
  },
  /** Côtes du coin, points d'eau, arrivée ailleurs. */
  async features(b) {
    const { p, shot } = await open(b, phone, { start: { lat: 48.88487, lng: 2.31655, label: '19 Rue Dulong, Paris' } });
    await shot('01-accueil');
    const go = await p.locator('#go').boundingBox(); ok(go.y + go.height <= 844, 'bouton Générer visible');
    await p.tap('#hillsBtn'); await p.waitForSelector('#hillList li', { timeout: 40000 }); await p.waitForTimeout(1500); await shot('02-cotes');
    const n = await p.locator('#hillList li').count(); ok(n >= 6, `${n} côtes, dont ${(await p.locator('#hillList b').allTextContents()).slice(0, 4).join(', ')}`);
    // La liste défile sans agrandir le panneau : une côte du bas s'affiche sur la carte restée visible.
    const cdp = await p.context().newCDPSession(p), touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 195, y }] });
    const top = async () => (await p.locator('#sheet').boundingBox()).y, before = await top();
    for (let k = 0; k < 3; k++) { await touch('touchStart', 720); for (let y = 700; y >= 480; y -= 20) { await touch('touchMove', y); await p.waitForTimeout(16); } await touch('touchEnd'); await p.waitForTimeout(350); }
    const scrolled = await p.evaluate(() => document.querySelector('#view-hills').scrollTop);
    ok(scrolled > 150 && Math.abs(await top() - before) < 3, `liste défilée de ${Math.round(scrolled)} px, panneau immobile`);
    await p.tap(`#hillList li:nth-child(${n - 1}) button`); await p.waitForTimeout(1300); await shot('02b-cote-du-bas');
    ok(await p.locator(`#hillList li:nth-child(${n - 1}) button.on`).count() === 1 && Math.abs(await top() - before) < 3, `côte du bas choisie, carte visible : ${await text(p, `#hillList li:nth-child(${n - 1}) b`)}`);
    await p.tap('#hillList li:nth-child(2) button'); await p.waitForTimeout(1300); await shot('03-cote-choisie');
    const name = await text(p, '#hillList li:nth-child(2) b');
    let r = await generate(p, '#hillGo'); await shot('04-resultat');
    ok(r.km >= 11.4 && r.km <= 12.6, `sortie autour de ${name} : ${r.km} km, +${r.up} m`);
    ok(await p.isVisible('#pois'), `sur le parcours : ${await text(p, '#pois')}`);
    await p.tap('#pois button:nth-child(2)'); await p.waitForTimeout(300);
    ok(await p.locator('.pin-poi').count() > 0, `${await p.locator('.pin-poi').count()} repères sur la carte`); ok(/Affichées sur la carte/.test(await text(p, '#pois')), `état écrit dans le bouton : ${await text(p, '#pois button:nth-child(2)')}`); await shot('05-eau');
    const big = (t) => p.locator(`.pin-poi.${t}:not(.small) svg`).count(), both = [await big('water'), await big('wc')];
    ok(both[0] > 0 && both[1] > 0, `icônes visibles ensemble : ${both[0]} eau, ${both[1]} toilettes`);
    await p.tap('#pois button:nth-child(2)'); await p.waitForTimeout(200); ok(await big('water') === both[0], 'masquer les toilettes ne change rien aux points d’eau'); await p.tap('#pois button:nth-child(2)'); await p.waitForTimeout(500);
    const spot = await p.evaluate(() => [...document.querySelectorAll('.pin-poi:not(.small)')].map((e) => { const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2; return e.contains(document.elementFromPoint(x, y)) && [x, y]; }).find(Boolean));
    await p.touchscreen.tap(...spot); await p.waitForTimeout(200);
    ok(/km \d/.test(await p.locator('.pin-poi.open span').textContent()), `repère touché : ${await p.locator('.pin-poi.open span').textContent()}`); await shot('05b-touche');
    await p.tap('#edit'); await p.waitForTimeout(500); ok((await text(p, '#hillPick b')) === name, 'la côte reste choisie'); await p.tap('#hillClear');
    await p.tap('#endBtn'); await p.waitForTimeout(500); await p.fill('#endInput', 'gare du nord paris'); await p.waitForSelector('#endSuggestions li', { timeout: 8000 });
    await p.tap('#endSuggestions li'); await p.waitForTimeout(1500); await shot('06-arrivee');
    r = await generate(p); await shot('07-arrivee-resultat'); ok(r.km >= 11.4 && r.km <= 12.6 && await p.locator('.pin-end').count() === 1, `jusqu’à ${await p.inputValue('#endInput')} : ${r.km} km, +${r.up} m`);
  },
  /** Position : refusée, sans réponse, lente au GPS, puis affinée. Il se passe toujours quelque chose de visible. */
  async geo(b) {
    const at = (la, lo, accuracy) => `{ coords: { latitude: ${la}, longitude: ${lo}, accuracy: ${accuracy} } }`;
    const cases = {
      refus: ['(ok, ko) => setTimeout(() => ko({ code: 1 }), 50)', 1500, ({ toast }) => /bloquée/.test(toast)],
      muet: ['() => {}', 10500, ({ toast, busy }) => /Pas de réponse/.test(toast) && !busy],
      lent: [`(ok, ko, o) => setTimeout(() => (o.enableHighAccuracy ? ko({ code: 3 }) : ok(${at(48.8867, 2.3431, 60)})), 300)`, 3000, ({ field, toast }) => /Paris/.test(field) && !toast],
      affine: [`(ok, ko, o) => setTimeout(() => ok(o.enableHighAccuracy ? ${at(48.886, 2.344, 8)} : ${at(48.89, 2.33, 900)}), o.enableHighAccuracy ? 1500 : 200)`, 5500, ({ field, toast, saved }) => Math.abs(saved.lat - 48.886) < 1e-6 && !toast && /Paris/.test(field)],
    };
    // Le bouton de la carte se contente de centrer : le départ ne bouge pas.
    const o = await open(b, { ...phone, geolocation: { latitude: 48.8867, longitude: 2.3431 }, permissions: ['geolocation'] }, { start: { lat: 48.88487, lng: 2.31655, label: '19 Rue Dulong, Paris' } });
    await o.p.tap('#geoBtn'); await o.p.waitForTimeout(2200); await o.shot('01-centrer');
    const me = await o.p.locator('.pin-me').boundingBox(), sheet = await o.p.locator('#sheet').boundingBox();
    ok(me && Math.abs(me.x + me.width / 2 - 195) < 6 && Math.abs(me.y + me.height / 2 - sheet.y / 2) < 20 && /* la ligne d'état du panneau a pu disparaître entre-temps */ /Dulong/.test(await o.p.inputValue('#address')), 'bouton de la carte : centrée sur moi, départ inchangé');
    await o.p.tap('#hereBtn'); await o.p.waitForTimeout(2500); await o.shot('02-partir');
    ok(!/Dulong/.test(await o.p.inputValue('#address')), `bouton de l’adresse : départ à ${await o.p.inputValue('#address')}`);
    await Promise.all(Object.entries(cases).map(async ([n, [fn, ms, good]]) => {
      const ctx = await b.newContext({ ...phone, serviceWorkers: 'block' }), p = await ctx.newPage();
      await p.addInitScript(`navigator.geolocation.getCurrentPosition = ${fn}`);
      await p.goto(URL0); await ready(p); await p.tap('#hereBtn'); await p.waitForTimeout(ms);
      const r = await p.evaluate(() => ({ field: document.querySelector('#address').value, toast: document.querySelector('#toast').hidden ? '' : document.querySelector('#toast span').textContent, busy: document.querySelector('#hereBtn').classList.contains('busy'), saved: JSON.parse(localStorage.getItem('dplus-start-v1')) }));
      ok(good(r), `position ${n} : ${r.toast || r.field}`);
    }));
  },
  /** Affiche et lien : le parcours reçu est le même, sur un appareil vierge. */
  async share(b) {
    const { p, shot } = await open(b, phone, { start: { lat: 48.88487, lng: 2.31655, label: '19 Rue Dulong, Paris' } });
    const r = await generate(p);
    await p.evaluate(() => { navigator.canShare = () => true; navigator.share = async (d) => { window.sent = { url: d.url, text: d.text, files: d.files?.map((f) => [f.name, f.type, f.size]) }; }; });
    await p.tap('#share'); await p.waitForFunction(() => document.querySelector('#shareImg').complete && document.querySelector('#shareImg').naturalWidth, null, { timeout: 10000 }); await p.waitForTimeout(300); await shot('01-partage');
    fs.writeFileSync(path.join(OUT, 'share-affiche.png'), Buffer.from((await p.evaluate(async () => { const c = document.createElement('canvas'), i = document.querySelector('#shareImg'); c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext('2d').drawImage(i, 0, 0); return c.toDataURL('image/png'); })).split(',')[1], 'base64'));
    await p.tap('#sharePic'); await p.waitForTimeout(300); const pic = await p.evaluate(() => window.sent); ok(pic?.files?.[0][1] === 'image/png' && pic.files[0][2] > 30000, `image envoyée : ${pic?.files?.[0].join(', ')}`);
    await p.tap('#share'); await p.waitForTimeout(800); await p.tap('#shareLink'); await p.waitForTimeout(300);
    const { url, text: msg } = await p.evaluate(() => window.sent); ok(url.length < 4000, `lien de ${url.length} caractères, « ${msg} »`);
    const c2 = await b.newContext({ ...phone, serviceWorkers: 'block' }), q = await c2.newPage(); q.on('pageerror', (e) => ok(false, e.message));
    await q.goto(url); await ready(q); await q.waitForTimeout(2600); await q.screenshot({ path: path.join(OUT, 'share-02-recu.png') });
    ok(await state(q) === 'result' && num(await text(q, '#rUp')) === r.up && num(await text(q, '#rDist')) === r.km, `reçu à l’identique : ${await text(q, '#rDist')} km, ${await text(q, '#rUp')} m`);
    ok(!(await q.url()).includes('#p='), 'adresse nettoyée'); await q.tap('#edit'); await q.waitForTimeout(500); ok(await state(q) === 'setup', 'modifiable');
  },
  /** Cas signalé : 19 rue Dulong, 20 km ±10 %, une même côte 1 fois ; animations réduites. */
  async dulong(b) {
    const { p, shot } = await open(b, { ...phone, reducedMotion: 'reduce' }, { start: { lat: 48.88487, lng: 2.31655, label: '19 Rue Dulong, Paris' } });
    await slide(p, '#dist', 20); await pick(p, 'tol', '0.1');
    await p.click('#options summary'); await pick(p, 'cap', '1'); await shot('01-reglages');
    const t = Date.now(), r = await generate(p); await shot('02-resultat');
    ok(r.km >= 18 && r.km <= 22 && r.up > 200, `${r.km} km, +${r.up} m en ${((Date.now() - t) / 1000).toFixed(1)} s`);
  },
  /** Une version plus récente est publiée : elle se propose, puis remplace l'ancienne. */
  async update(b) {
    const root = path.resolve(__dirname, '..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dplus-'));
    for (const f of ['index.html', 'style.css', 'sw.js', 'manifest.webmanifest', 'js', 'vendor', 'assets']) fs.cpSync(path.join(root, f), path.join(dir, f), { recursive: true });
    const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', webmanifest: 'application/json', svg: 'image/svg+xml' };
    const srv = require('http').createServer((q, r) => {
      const f = path.join(dir, q.url.split('?')[0].replace(/\/$/, '/index.html'));
      if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { 'Content-Type': types[f.split('.').pop()] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
    }).listen(8099, '127.0.0.1');
    const ctx = await b.newContext(phone), p = await ctx.newPage(), url = 'http://127.0.0.1:8099/';
    await p.goto(url); await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20000 });
    await p.reload(); await ready(p); // appli à peine ouverte : elle ne doit pas se recharger d'elle-même
    const edit = (f, a, z) => fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(dir, f), 'utf8').replace(a, z));
    edit('index.html', '<title>Dré', '<title>Version 2'); edit('sw.js', /VERSION = '\w+'/, "VERSION = 'v2'");
    await p.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
    await p.waitForSelector('#toast:not([hidden])', { timeout: 15000 }); await p.screenshot({ path: path.join(OUT, 'update-01.png') });
    ok(await p.title() === 'Dré', 'la version ouverte ne change pas sans accord');
    await p.tap('#toast button'); await p.waitForFunction(() => document.title === 'Version 2', null, { timeout: 10000 });
    ok(await p.evaluate(() => document.querySelector('#launch').classList.contains('quick')), 'ouverture non rejouée après la mise à jour');
    ok(true, `mise à jour appliquée ; caches : ${await p.evaluate(() => caches.keys().then((k) => k.join(', ')))}`);
    srv.close(); fs.rmSync(dir, { recursive: true });
  },
  /** Installation, ouverture et génération hors connexion, mise à jour. */
  async pwa(b) {
    const { ctx, p, shot } = await open(b, phone, { sw: true, start: { lat: 48.88487, lng: 2.31655, label: '19 Rue Dulong, Paris' } });
    await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20000 });
    await p.reload(); await ready(p);
    await generate(p); // remplit les caches
    await ctx.setOffline(true); await p.waitForTimeout(300);
    await p.reload(); await ready(p); await shot('01-hors-connexion');
    ok(true, 'ouverture hors connexion');
    const r = await generate(p); await shot('02-resultat-hors-connexion'); ok(r.up > 100, `parcours hors connexion : ${r.km} km, +${r.up} m`);
    const m = await p.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
    ok(m.display === 'standalone' && m.icons.length >= 3, 'manifeste');
  },
};

(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], proxy: process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } : undefined });
  try { await scenarios[name](b); } catch (e) { ok(false, e.message.split('\n').slice(0, 3).join(' ')); }
  await b.close();
  process.exit(bad ? 1 : 0);
})();
