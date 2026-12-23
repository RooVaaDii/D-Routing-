// Tout ce qui s'anime sur la carte, dessiné par le GPU dans deux calques MapLibre maison :
// - « ground » (sous les rues) : relief en courbes de niveau, dévoilé par un disque qui grandit ;
// - « traces » (sous les noms) : vague de tuiles pendant le téléchargement, rues reçues,
//   parcours testés, variantes et parcours retenu.
//
// Rien n'est recalculé par MapLibre pendant une animation : les géométries sont envoyées une fois
// au GPU, en mètres autour du départ (voir geo.js, localFrame), et chaque image ne change que
// quelques nombres (temps, avancement, opacité). La carte n'a ni inclinaison ni rotation : passer
// des mètres à l'écran est une simple mise à l'échelle.

import { localFrame, WORLD_M } from './geo.js';

const ease = (t) => 1 - (1 - t) ** 3;
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/** Valeur animée : va de a à b en ms millisecondes. */
class Anim {
  constructor(v = 0) { this.a = this.b = v; this.t0 = 0; this.ms = 0; }
  to(v, ms = 0, delay = 0) { const now = performance.now(); this.a = this.at(now); this.b = v; this.t0 = now + delay; this.ms = ms; return this; }
  at(now) { return this.ms > 0 ? this.a + (this.b - this.a) * ease(clamp01((now - this.t0) / this.ms)) : now >= this.t0 ? this.b : this.a; }
  busy(now) { return now < this.t0 + this.ms; }
}

// --- Shaders ---------------------------------------------------------------------------------

const HEAD = '#version 300 es\nprecision highp float;\nprecision highp sampler2D;\n';

// Carré couvrant la zone, en mètres.
const QUAD_VS = `${HEAD}
uniform vec4 u_view; uniform float u_half; out vec2 v_p;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  v_p = c * u_half;
  gl_Position = vec4((v_p - u_view.xy) * u_view.zw, 0.0, 1.0);
}`;

const GROUND_FS = `${HEAD}
uniform sampler2D u_dem; uniform vec4 u_rect; uniform vec2 u_size;
uniform float u_radius, u_reveal, u_alpha, u_step, u_ppm, u_range, u_dpr; uniform vec3 u_ink;
in vec2 v_p; out vec4 o;
// Altitude (x) et pente vers l'est et le sud (yz), par B-spline cubique sur 4 × 4 cases lues en pleine
// précision : le filtrage du GPU arrondit à quelques centimètres près, et les courbes trembleraient de près.
vec3 dem(vec2 p) {
  vec2 cell = u_rect.zw / u_size, uv = (p - u_rect.xy) / cell - 0.5, i = floor(uv), f = uv - i, g = 1.0 - f;
  vec2 w[4] = vec2[4](g*g*g / 6.0, (4.0 - 6.0*f*f + 3.0*f*f*f) / 6.0, (4.0 - 6.0*g*g + 3.0*g*g*g) / 6.0, f*f*f / 6.0);
  vec2 d[4] = vec2[4](-g*g * 0.5, (3.0*f*f - 4.0*f) * 0.5, (4.0*g - 3.0*g*g) * 0.5, f*f * 0.5);
  ivec2 o = ivec2(i) - 1, top = ivec2(u_size) - 1;
  vec3 s = vec3(0.0);
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    float h = texelFetch(u_dem, clamp(o + ivec2(x, y), ivec2(0), top), 0).r;
    s += h * vec3(w[x].x * w[y].y, d[x].x * w[y].y, w[x].x * d[y].y);
  }
  return vec3(s.x, s.yz / cell);
}
// perPx : dénivelé d'un pixel au suivant
float line(float h, float perPx, float every, float px) {
  float f = h / every, w = max(perPx / every, 1e-5);
  float d = abs(fract(f - 0.5) - 0.5) / w;
  return (1.0 - smoothstep(px * 0.5, px * 0.5 + 1.0, d)) * (1.0 - smoothstep(0.25, 0.6, w));
}
void main() {
  float d = length(v_p);
  float edge = 1.0 - smoothstep(u_radius * 0.72, u_radius, d);
  float soft = min(u_radius * 0.12, 90.0 / u_ppm);
  float mask = edge * (1.0 - smoothstep(u_reveal - soft, u_reveal, d));
  float front = u_reveal < u_radius ? exp(-pow((d - u_reveal) * u_ppm / 5.0, 2.0)) * edge * 0.35 : 0.0;
  if (mask + front <= 0.002) { o = vec4(0.0); return; }
  vec3 t = dem(v_p);
  float h = t.x, perPx = length(t.yz) / u_ppm;
  vec2 n = t.yz;
  float shade = clamp(dot(n, vec2(0.7071)) * 1.6, 0.0, 0.5);          // versants à l'ombre (lumière au nord-ouest)
  float slope = smoothstep(0.004, 0.03, length(n));                    // terrain plat : courbes presque effacées (bruit)
  float a = (line(h, perPx, u_step, 1.0 * u_dpr) * 0.20 + line(h, perPx, u_step * 5.0, 1.5 * u_dpr) * 0.22) * mix(0.15, 1.0, slope);
  a = a + shade * 0.34 + 0.07 * h / u_range;
  a = (min(a, 0.6) * mask + front) * u_alpha;
  o = vec4(u_ink * a, a);
}`;

// Vague de tuiles : tout est calculé par pixel, aucune géométrie.
const GRID_FS = `${HEAD}
uniform float u_radius, u_time, u_alpha, u_ppm, u_cell; uniform vec3 u_ink;
uniform sampler2D u_born; uniform vec3 u_tile; // instant de réception de chaque tuile (s, < 0 : attendue) ; coin et côté (m)
in vec2 v_p; out vec4 o;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 id = floor(v_p / u_cell), c = (id + 0.5) * u_cell;
  float d = length(c);
  if (d > u_radius) { o = vec4(0.0); return; }
  vec2 q = abs(v_p - c) * u_ppm; float half_ = u_cell * u_ppm * 0.5;
  float inside = 1.0 - smoothstep(half_ - 1.0, half_ - 0.25, max(q.x, q.y));   // joint d'un pixel environ
  float wave = 0.5 + 0.5 * cos(6.28318 * (d * u_ppm / 260.0 - u_time * 0.62));
  float a = 0.028 + 0.13 * wave * wave * wave * wave + 0.02 * hash(id);
  float left = 1.0; // les cases d'une tuile reçue se dissolvent, chacune à son moment
  ivec2 at = ivec2(floor((c - u_tile.xy) / u_tile.z));
  if (u_tile.z > 0.0 && all(greaterThanEqual(at, ivec2(0))) && all(lessThan(at, textureSize(u_born, 0)))) {
    float born = texelFetch(u_born, at, 0).r;
    if (born >= 0.0) {
      float k = (u_time - born) * 2.2 - hash(id + 7.0) * 0.9;
      left = 1.0 - smoothstep(0.0, 0.5, k);
      a += 0.10 * exp(-pow((k - 0.1) * 6.0, 2.0));
    }
  }
  a *= inside * left * u_alpha * (1.0 - smoothstep(u_radius * 0.8, u_radius, d));
  o = vec4(u_ink * a, a);
}`;

// Lignes : un rectangle par segment, découpé en capsule dans le fragment (jointures rondes).
const LINE_VS = `${HEAD}
layout(location = 0) in vec4 a_seg; layout(location = 1) in float a_s;
uniform vec4 u_view; uniform float u_ppm, u_w;
out vec2 v_p; flat out float v_len; out float v_s; out float v_d;
void main() {
  vec2 a = a_seg.xy, b = a_seg.zw, t = b - a; float len = length(t); t = len > 0.0 ? t / len : vec2(1.0, 0.0);
  float w = (u_w * 0.5 + 1.0) / u_ppm;
  float along = (gl_VertexID & 1) == 0 ? -w : len + w, side = gl_VertexID < 2 ? -w : w;
  vec2 p = a + t * along + vec2(-t.y, t.x) * side;
  v_p = vec2(along, side) * u_ppm; v_len = len * u_ppm; v_s = a_s; v_d = length(p);
  gl_Position = vec4((p - u_view.xy) * u_view.zw, 0.0, 1.0);
}`;
const LINE_FS = `${HEAD}
uniform vec4 u_color; uniform float u_w, u_ppm, u_until, u_front, u_arrows, u_dpr;
in vec2 v_p; flat in float v_len; in float v_s; in float v_d; out vec4 o;
void main() {
  float along = clamp(v_p.x, 0.0, v_len);
  float s = v_s * u_ppm + along;                         // distance depuis le début du tracé (px)
  float end = min(v_len, max(0.0, u_until * u_ppm - v_s * u_ppm));
  if (v_s > u_until) discard;
  float d = length(vec2(v_p.x - clamp(v_p.x, 0.0, end), v_p.y));
  float a = 1.0 - smoothstep(u_w * 0.5 - 0.5, u_w * 0.5 + 0.5, d);
  a *= 1.0 - smoothstep(u_front * 0.86, u_front, v_d);   // front circulaire (rues)
  vec3 rgb = u_color.rgb;
  if (u_arrows > 0.0) {                                  // chevrons blancs : le sens de course
    float gap = 78.0 * u_dpr, k = mod(s + abs(v_p.y) * 0.9, gap) - gap * 0.5;
    rgb = mix(rgb, vec3(1.0), u_arrows * (1.0 - smoothstep(0.55 * u_dpr, 1.05 * u_dpr, abs(k))) * (1.0 - smoothstep(u_w * 0.5 - 1.6 * u_dpr, u_w * 0.5 - 0.7 * u_dpr, abs(v_p.y))));
  }
  a *= u_color.a;
  if (a <= 0.003) discard;
  o = vec4(rgb * a, a);
}`;

// --- Tracés -----------------------------------------------------------------------------------

/** Une ligne à l'écran : couleur, largeur (px), opacité et part dessinée, toutes animables. */
class Trace {
  constructor(scene, seg, s, length, { color, width, casing = 0, alpha = 1, arrows = false, order = 0 }) {
    Object.assign(this, { scene, length, color, width, casing, arrows, order, n: s.length });
    this.data = [seg, s];
    this.alpha = new Anim(alpha); this.drawn = new Anim(0); this.front = null; this.dead = false;
  }
  /** Dessine le tracé du début à la fin. */
  draw(ms = 0, delay = 0) { this.drawn.to(1, ms, delay); this.scene.wake(); return this; }
  /** Part dessinée, imposée (0 → 1) : pour suivre une autre animation. */
  show(k) { this.drawn = new Anim(k); this.scene.wake(); return this; }
  fade(alpha, ms = 0, delay = 0) { this.alpha.to(alpha, ms, delay); this.scene.wake(); return this; }
  /** Fondu puis suppression. */
  remove(ms = 0, delay = 0) { this.dead = true; return this.fade(0, ms, delay); }
}

export class Scene {
  /**
   * map : carte MapLibre dont le style est chargé ; colors : jetons { ink, accent, bg } ;
   * below / labels : identifiants des calques sous lesquels s'insèrent le relief et les tracés.
   */
  constructor(map, colors, { below, labels }) {
    this.map = map;
    this.c = Object.fromEntries(Object.entries(colors).filter(([, v]) => /^#[0-9a-f]{6}$/i.test(v)).map(([k, v]) => [k, hexRgb(v)]));
    this.traces = []; this.streets = []; this.trash = [];
    this.setCenter([48.8566, 2.3522]);
    this.grid = { alpha: new Anim(0), tiles: null };
    this.ground = { alpha: new Anim(0), reveal: new Anim(0), relief: null };
    this.streetAlpha = new Anim(0);
    const layer = (id, render) => ({
      id, type: 'custom', renderingMode: '2d',
      onAdd: (_, gl) => this._init(gl),
      render: (gl) => { try { render.call(this, gl); } catch (e) { this.onError?.(e); this.map.removeLayer(id); } },
    });
    map.on('webglcontextlost', () => { this.gl = null; });
    map.addLayer(layer('scene-ground', this._renderGround), below);
    map.addLayer(layer('scene-traces', this._renderTraces), labels);
  }

  wake() { this.map.triggerRepaint(); }

  // --- Chargement du terrain ---

  /** Nouveau repère : tout ce qui suit est exprimé en mètres autour de ce point. */
  setCenter(center) {
    if (this.frame && this.frame.lat0 === center[0] && this.frame.lon0 === center[1]) return;
    for (const t of this.traces || []) this.trash.push(t);
    this.traces = [];
    this.frame = localFrame(center);
  }

  /** Début du téléchargement : la grille de tuiles apparaît et ondule. */
  beginLoad(center, radius) {
    this._dropStreets();
    this.setCenter(center);
    this.radius = radius;
    this.t0 = performance.now();
    this.grid = { alpha: new Anim(0).to(1, 500), tiles: null };
    this.ground.alpha = new Anim(0); this.ground.reveal = new Anim(0); this.ground.relief = null;
    this.streetAlpha = new Anim(1);
    this.wake();
  }
  /** Tuiles attendues : [[x, y, côté], …] en mètres, sur une grille régulière. */
  setTiles(tiles) {
    const side = tiles[0][2], x = Math.min(...tiles.map((t) => t[0])), y = Math.min(...tiles.map((t) => t[1]));
    const at = tiles.map((t) => [Math.round((t[0] - x) / side), Math.round((t[1] - y) / side)]);
    const w = Math.max(...at.map((a) => a[0])) + 1, h = Math.max(...at.map((a) => a[1])) + 1;
    this.grid.tiles = { x, y, side, w, h, index: at.map(([i, j]) => j * w + i), born: new Float32Array(w * h).fill(-1), dirty: true };
  }
  /** Tuile reçue : ses cases se dissolvent et ses rues apparaissent. */
  tileDone(index, lines) {
    const g = this.grid.tiles;
    if (g) { g.born[g.index[index]] = (performance.now() - this.t0) / 1000; g.dirty = true; }
    if (lines?.length) this.streets.push({ seg: lines, n: lines.length / 4, born: performance.now() });
    this.wake();
  }
  /** Altitudes reçues : le relief se dévoile depuis le départ. */
  setRelief(relief, ms = 2200) {
    this.ground.relief = relief; this.ground.dirty = true;
    this.ground.alpha = new Anim(1);
    this.ground.reveal = new Anim(0).to(this.radius * 1.15, ms);
    this.wake();
  }
  /** Terrain déjà en mémoire : la séquence est rejouée en accéléré (ms). */
  replay(ms) {
    if (!this.ground.relief) return;
    this.ground.alpha = new Anim(1);
    this.ground.reveal = new Anim(0).to(this.radius * 1.15, ms);
    this.streetAlpha = new Anim(1);
    this.streetFront = new Anim(0).to(this.radius * 1.2, ms * 1.1);
    this.wake();
  }
  /** Fin du chargement : grille et rues s'effacent ; le relief reste en fond, discret. */
  settle(ms = 700, reliefAlpha = 0.55) {
    this.grid.alpha.to(0, ms);
    this.streetAlpha.to(0, ms);
    this.ground.alpha.to(this.ground.relief ? reliefAlpha : 0, ms);
    this.wake();
  }
  hideGround(ms = 500) { this.ground.alpha.to(0, ms); this.grid.alpha.to(0, ms); this.streetAlpha.to(0, ms); this.wake(); }

  // --- Tracés ---

  /** Ajoute un tracé ; at(i) renvoie [lat, lon] du point i. */
  addTrace(n, at, opts) {
    const seg = new Float32Array(Math.max(0, n - 1) * 4), s = new Float32Array(Math.max(0, n - 1));
    let [la, lo] = at(0), x0 = this.frame.x(lo), y0 = this.frame.y(la), d = 0;
    for (let i = 1; i < n; i++) {
      [la, lo] = at(i);
      const x = this.frame.x(lo), y = this.frame.y(la);
      seg.set([x0, y0, x, y], (i - 1) * 4); s[i - 1] = d;
      d += Math.hypot(x - x0, y - y0); x0 = x; y0 = y;
    }
    const t = new Trace(this, seg, s, d, opts);
    this.traces.push(t);
    this.traces.sort((a, b) => a.order - b.order);
    return t;
  }

  // --- WebGL ---

  _init(gl) {
    if (this.gl === gl) return;
    this.gl = gl;
    const prog = (vs, fs) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`shader : ${gl.getShaderInfoLog(sh)}`);
        gl.attachShader(p, sh);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`programme : ${gl.getProgramInfoLog(p)}`);
      const u = {};
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const name = gl.getActiveUniform(p, i).name; u[name.replace('[0]', '')] = gl.getUniformLocation(p, name);
      }
      return { p, u };
    };
    this.pGround = prog(QUAD_VS, GROUND_FS); this.pGrid = prog(QUAD_VS, GRID_FS); this.pLine = prog(LINE_VS, LINE_FS);
    this.vaoQuad = gl.createVertexArray();
    // Contexte recréé (carte restaurée par le navigateur) : les données seront renvoyées.
    for (const t of [...this.traces, ...this.streets]) t.gpu = null;
    this.ground.dirty = true; this.tex = this.bornTex = null;
    if (this.grid.tiles) this.grid.tiles.dirty = true;
  }

  /** Vue courante : centre (m), mètres → coordonnées écran, pixels par mètre. */
  _view(gl) {
    const c = this.map.getCenter(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    const dpr = W / this.map.getCanvas().clientWidth || 1;
    const ppm = (512 * 2 ** this.map.getZoom() * dpr) / (WORLD_M * this.frame.scale);
    return { x: this.frame.x(c.lng), y: this.frame.y(c.lat), sx: (2 * ppm) / W, sy: (-2 * ppm) / H, ppm, dpr };
  }

  _renderGround(gl) {
    const g = this.ground, now = performance.now(), alpha = g.alpha.at(now);
    if (g.alpha.busy(now) || g.reveal.busy(now)) this.wake();
    if (!g.relief || alpha <= 0.004) return;
    const r = g.relief;
    if (g.dirty) {
      this.tex ||= gl.createTexture();
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
      this._upload(gl, gl.R32F, r.w, r.h, r.data, gl.NEAREST);
      g.dirty = false;
    }
    const v = this._view(gl), { p, u } = this.pGround;
    this._begin(gl, p, this.vaoQuad);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.uniform1i(u.u_dem, 0);
    gl.uniform4f(u.u_view, v.x, v.y, v.sx, v.sy); gl.uniform1f(u.u_half, this.radius);
    gl.uniform4f(u.u_rect, r.x, r.y, r.sw, r.sh); gl.uniform2f(u.u_size, r.w, r.h);
    gl.uniform1f(u.u_radius, this.radius); gl.uniform1f(u.u_reveal, g.reveal.at(now)); gl.uniform1f(u.u_alpha, alpha);
    // Équidistance adaptée au relief de la zone et au zoom.
    const base = [2, 3, 4, 5, 10, 20, 25, 50, 100].find((s) => r.range / s <= 45) || 200;
    gl.uniform1f(u.u_step, v.ppm / v.dpr < 0.03 ? base * 2 : base);
    gl.uniform1f(u.u_ppm, v.ppm); gl.uniform1f(u.u_dpr, v.dpr); gl.uniform1f(u.u_range, Math.max(r.range, 40)); gl.uniform3fv(u.u_ink, this.c.ink);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  _renderTraces(gl) {
    const now = performance.now(), v = this._view(gl);
    let busy = false;
    for (const t of this.trash) this._free(gl, t);
    this.trash.length = 0;

    const ga = this.grid.alpha.at(now);
    if (this.grid.alpha.busy(now) || ga > 0.004) busy = true;
    if (ga > 0.004 && this.radius) {
      const { p, u } = this.pGrid;
      this._begin(gl, p, this.vaoQuad);
      gl.uniform4f(u.u_view, v.x, v.y, v.sx, v.sy); gl.uniform1f(u.u_half, this.radius); gl.uniform1f(u.u_radius, this.radius);
      gl.uniform1f(u.u_time, (now - this.t0) / 1000); gl.uniform1f(u.u_alpha, ga);
      gl.uniform1f(u.u_ppm, v.ppm / v.dpr); gl.uniform3fv(u.u_ink, this.c.ink);
      let cell = 40; while (cell * v.ppm / v.dpr < 9) cell *= 2; // au moins 9 px à l'écran
      gl.uniform1f(u.u_cell, cell);
      const g = this.grid.tiles;
      this.bornTex ||= gl.createTexture();
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.bornTex); gl.uniform1i(u.u_born, 0);
      if (g?.dirty) { this._upload(gl, gl.R32F, g.w, g.h, g.born, gl.NEAREST); g.dirty = false; }
      gl.uniform3f(u.u_tile, g?.x ?? 0, g?.y ?? 0, g && !g.dirty ? g.side : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    const { p, u } = this.pLine;
    this._begin(gl, p, null);
    gl.uniform4f(u.u_view, v.x, v.y, v.sx, v.sy); gl.uniform1f(u.u_ppm, v.ppm); gl.uniform1f(u.u_dpr, v.dpr);
    gl.uniform1f(u.u_front, 1e9); gl.uniform1f(u.u_until, 1e9); gl.uniform1f(u.u_arrows, 0);

    // Rues reçues : encre légère.
    const sa = this.streetAlpha.at(now);
    if (this.streetAlpha.busy(now) || this.streetFront?.busy(now)) busy = true;
    if (sa > 0.004 && this.streets.length) {
      const near = Math.max(0.35, clamp01(v.ppm / v.dpr / 0.14)); // de loin, un réseau dense resterait une masse noire
      gl.uniform1f(u.u_w, 1.1 * v.dpr);
      if (this.streetFront) gl.uniform1f(u.u_front, Math.max(1, this.streetFront.at(now)));
      for (const s of this.streets) {
        const k = clamp01((now - s.born) / 900); if (k < 1) busy = true;
        this._line(gl, s, null);
        gl.uniform4f(u.u_color, ...this.c.ink, 0.42 * near * ease(k) * sa);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.n);
      }
      gl.uniform1f(u.u_front, 1e9);
    } else if (sa <= 0.004 && !this.streetAlpha.busy(now)) this.streetFront = null;

    for (const t of this.traces) {
      const a = t.alpha.at(now), k = t.drawn.at(now);
      if (t.alpha.busy(now) || t.drawn.busy(now)) busy = true;
      else if (t.dead && a <= 0.004) { this.trash.push(t); continue; }
      if (a <= 0.004 || k <= 0) continue;
      this._line(gl, t, t.data[1]);
      gl.uniform1f(u.u_until, k >= 1 ? 1e9 : t.length * k);
      if (t.casing) {
        gl.uniform1f(u.u_w, (t.width + t.casing * 2) * v.dpr); gl.uniform1f(u.u_arrows, 0); gl.uniform4f(u.u_color, 1, 1, 1, a);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, t.n);
      }
      gl.uniform1f(u.u_w, t.width * v.dpr); gl.uniform1f(u.u_arrows, t.arrows ? 1 : 0); gl.uniform4f(u.u_color, ...this.c[t.color], a);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, t.n);
    }
    if (this.trash.length) { this.traces = this.traces.filter((t) => !this.trash.includes(t)); busy = true; }
    gl.bindVertexArray(null);
    if (busy) this.wake();
  }

  /** Envoie une grille de flottants dans la texture active. */
  _upload(gl, format, w, h, data, filter) {
    // MapLibre peut laisser d'autres réglages d'envoi : on repart de valeurs connues.
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, w, h, 0, gl.RED, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  _begin(gl, program, vao) {
    gl.useProgram(program); gl.bindVertexArray(vao);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Active la géométrie d'une ligne (envoyée au GPU au premier affichage). */
  _line(gl, t, s) {
    if (!t.gpu) {
      t.gpu = { vao: gl.createVertexArray(), seg: gl.createBuffer(), s: s && gl.createBuffer() };
      gl.bindVertexArray(t.gpu.vao);
      const attr = (loc, buf, data, size) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(loc, 1);
      };
      attr(0, t.gpu.seg, t.data ? t.data[0] : t.seg, 4);
      if (s) attr(1, t.gpu.s, s, 1); else gl.vertexAttrib1f(1, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    } else gl.bindVertexArray(t.gpu.vao);
    if (!s) gl.vertexAttrib1f(1, 0);
  }
  _free(gl, t) { if (t.gpu) { gl.deleteVertexArray(t.gpu.vao); gl.deleteBuffer(t.gpu.seg); if (t.gpu.s) gl.deleteBuffer(t.gpu.s); t.gpu = null; } }
  _dropStreets() { this.trash.push(...this.streets); this.streets = []; this.streetFront = null; }
}
