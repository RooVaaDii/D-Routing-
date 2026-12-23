// Géométrie de la marque Dré. Une seule couleur.
// - symbole : la ville à gauche, la montagne à droite, une même pente jusqu'au sommet ; les pièces
//   sont séparées par des rues d'un côté, par des failles de l'autre ;
// - mot : capitales larges et lourdes (d'après Anybody, licence OFL), accent coupé à l'angle des toits.
const COLORS = { ink: '#111214', bg: '#F6F6F4', white: '#FFFFFF' };

// De gauche à droite : quatre immeubles, puis la montagne en trois pans.
const PIECES = [
  'M8 360V286H52V360Z',
  'M62 360V226L74 208H112V360Z',
  'M122 360V252H146V360Z',
  'M156 360V158L186 136V360Z',
  'M196 360V112L238 34L274 104L252 168L284 236L262 360Z',
  'M284 122L318 176L304 214L330 276L316 360H272L294 236L263 170Z',
  'M328 192L352 214L408 360H326L340 276L315 216Z',
];
const PEAK = { box: [8, 34, 400, 326], paths: PIECES };

const WORD = {
  box: [0, -44, 354.4, 144],
  path: 'M0 100H69.8Q94.3 100 106.7 88.4Q119.2 76.7 119.2 49.9Q119.2 23.2 106.8 11.6Q94.4 0 69.8 0H0ZM35.7 76.6V23.4H60.9Q72.4 23.4 78 28.2Q83.6 33 83.6 49.9Q83.6 66.9 78 71.7Q72.4 76.6 60.9 76.6Z'
    + 'M128.2 100H163.9V64.8H203.6Q223.6 64.8 233.1 56.4Q242.6 48 242.6 32.8Q242.6 17.4 233.6 8.7Q224.7 0 205.6 0H128.2ZM206 100H245.6L209.9 52.9L174 53.4ZM163.9 43.2V23.4H194.7Q201.2 23.4 204 25.8Q206.8 28.2 206.8 33.4Q206.8 38.4 204.1 40.8Q201.3 43.2 194.7 43.2Z'
    + 'M254.6 100H354.4V76.6H290.3V60.7H348.9V38.7H290.3V23.4H354.4V0H254.6Z'
    + 'M290.3 -10V-19L325 -44H354.4V-39.5L313.5 -10Z',
};
const svg = (shape, attrs = '') => `<svg viewBox="${shape.box.join(' ')}"${attrs}><path d="${shape.path || shape.paths.join('')}"/></svg>`;
module.exports = { COLORS, PEAK, WORD, svg };
