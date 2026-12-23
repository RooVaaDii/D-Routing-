// Géométrie de la marque Dré. Une seule couleur ; tout est taillé au même angle : la pente.
// - symbole : un galet fendu ; la tranche du haut a glissé et devient l'accent du « é » ;
// - mot : lettres rondes et lourdes, terminaisons coupées dans la pente.
const SLOPE = 35, R = 160;
const COLORS = { ink: '#111214', bg: '#F6F6F4', white: '#FFFFFF' };
const f = (v) => +v.toFixed(2), rad = SLOPE * Math.PI / 180, K = Math.tan(rad);

// --- Symbole, dans un repère centré sur le galet et tourné de -35° (l'axe x suit la pente) ---------
const half = (y) => Math.sqrt(R * R - y * y), arc = `A${R} ${R} 0 0 1`;
const top = -0.33 * R, cut = 0.13 * R, notch = 0.17 * R, slide = 0.34 * R;
const mark = {
  R, slide, cutY: top + cut / 2, // position de la fente : l'écran de lancement s'ouvre au même endroit
  cap: `M${f(-half(top))} ${f(top)}${arc} ${f(half(top))} ${f(top)}Z`,
  body: `M${f(-half(top + cut))} ${f(top + cut)}H${f(half(top + cut))}${arc} ${f(half(notch))} ${f(notch)}H${f(-0.2 * R)}V${f(notch + cut)}H${f(half(notch + cut))}${arc} ${f(-half(top + cut))} ${f(top + cut)}Z`,
  box: [-R - 2, -1.2 * R - 2, 2 * R + 4, 2.2 * R + 4],
};
const markInner = (color) => `<g fill="${color}" transform="rotate(${-SLOPE})"><path d="${mark.body}"/><path transform="translate(${f(slide)} 0)" d="${mark.cap}"/></g>`;

// --- Mot « dré » ------------------------------------------------------------------------------------
function word(ink = 'currentColor') {
  const w = 33, r = 46, gap = 12, Ro = r + w / 2, Ri = Ro - w, b = 200 - Ro, up = b - Ro - 62;
  const ring = (cx) => `M${f(cx - Ro)} ${b}A${Ro} ${Ro} 0 1 1 ${f(cx + Ro)} ${b}A${Ro} ${Ro} 0 1 1 ${f(cx - Ro)} ${b}ZM${f(cx - Ri)} ${b}A${Ri} ${Ri} 0 1 0 ${f(cx + Ri)} ${b}A${Ri} ${Ri} 0 1 0 ${f(cx - Ri)} ${b}Z`;
  const p = (d) => `<path fill="${ink}" d="${d}"/>`;
  const stem = Ro + Ri;
  let o = p(ring(Ro)) + p(`M${stem} 200V${f(up + w * K)}L${stem + w} ${up}V200Z`);
  // r : le bras s'arrête sur une coupe dans la pente
  let x = stem + w + gap;
  const tip = w / K + 1;
  o += p(`M${x} 200V${b}A${Ro} ${Ro} 0 0 1 ${f(x + Ro)} ${f(b - Ro)}H${f(x + Ro + tip)}L${f(x + Ro + 1)} ${f(b - Ri)}H${f(x + Ro)}A${Ri} ${Ri} 0 0 0 ${f(x + w)} ${b}V200Z`);
  x += Ro + tip + gap - Ro * 0.5;
  // é : anneau ouvert sous une barre qui suit la pente, puis l'accent, parallèle
  const cx = x + Ro, bar = w * 0.36, open = bar + 14, turn = `transform="translate(${f(cx)} ${b}) rotate(${-SLOPE})"`;
  o += `<mask id="dre-e" maskUnits="userSpaceOnUse" x="0" y="0" width="500" height="220"><rect width="500" height="220" fill="#fff"/><path ${turn} d="M0 ${f(bar)}H200V${f(open)}H0Z" fill="#000"/></mask>`
    + `<g mask="url(#dre-e)">${p(ring(cx))}</g><path ${turn} fill="${ink}" d="M${-r} ${f(-bar)}H${r}V${f(bar)}H${-r}Z"/>`;
  const L = Ro * 1.02, h = w * 0.36, mx = cx + L * 0.2, my = b - Ro - 16 - h - L * 0.2 * K;
  o += p(`M${f(mx - L / 2)} ${f(my + h + L / 2 * K)}V${f(my - h + L / 2 * K)}L${f(mx + L / 2)} ${f(my - h - L / 2 * K)}V${f(my + h - L / 2 * K)}Z`);
  const y0 = Math.min(up, my - h - L / 2 * K);
  return { inner: o, box: [0, f(y0), f(cx + Ro), f(200 - y0)] };
}
module.exports = { SLOPE, COLORS, mark, markInner, word };
