// S18: the shark renderer, the approved design's drawing code (shape B3 Heavy, Dusk, deep water;
// Blue approved the design on 2026-11-18 and its code for this public repo on 2026-12-19,
// docs/DECISIONS.md). An ES module on the vendored Three.js 0.160.0. The blocks marked "approved"
// are copied from the approved page and are not retuned; the blocks marked "glue" are Mako's.
//
// It publishes `window.ccSharkRenderer.create(deps)` and fires `mako-shark-renderer-ready`.
// create() returns { draw(frame), resize(), setLook(next), settings(), dispose(), canvas }; it
// throws a refusal with a fixed `kind` (deps-missing, shape-not-checked, shape-unsupported,
// webgl-unavailable, tap-missing), and reports webgl-context-lost, shader-failed and
// draw-failed (a redraw in resize() that throws) through onError, all of which
// the brain tab shows, never a blank box. shark-shape.js checks the shape file and runs the clock.
import * as THREE from './vendor/three/three.module.min.js';
import { EffectComposer } from './vendor/three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from './vendor/three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from './vendor/three/addons/postprocessing/OutputPass.js';

/* ---- approved: looks (source 245-267) ---- */
// The nebula family: Dusk-like, with a third "gas" colour in the core and stars tinted like a nebula.
const NEBULA = {
  dusk:     null,
  duskneb:  { name: 'Dusk Nebula', shell: '#2a5cf0', edge: '#a88cff', rim: 1.65, fill: 0.20, grain: 0.55, bloom: 1.05, filaments: 0.95, sparkles: 0.6, core: 0.8, hot: '#ffb04a', deep: '#ff5a6a', mist: '#5a7cff', nebula: 1, flow: 0.7 },
  orion:    { name: 'Orion', shell: '#3a3fd8', edge: '#c58cff', rim: 1.7, fill: 0.20, grain: 0.5, bloom: 1.15, filaments: 0.9, sparkles: 0.65, core: 0.8, hot: '#ffd1e8', deep: '#ff3fa4', mist: '#3cc8ff', nebula: 1, flow: 0.7 },
  carina:   { name: 'Carina', shell: '#2b2f9e', edge: '#b08cff', rim: 1.6, fill: 0.22, grain: 0.55, bloom: 1.1, filaments: 0.9, sparkles: 0.7, core: 0.85, hot: '#ffc070', deep: '#e2486a', mist: '#7a3cff', nebula: 1, flow: 0.7 },
  helix:    { name: 'Helix', shell: '#1f6fd0', edge: '#7fe0ff', rim: 1.7, fill: 0.18, grain: 0.5, bloom: 1.1, filaments: 0.85, sparkles: 0.6, core: 0.8, hot: '#ff9a4a', deep: '#d8325a', mist: '#24d0c0', nebula: 1, flow: 0.75 },
  veil:     { name: 'Veil', shell: '#2c4bff', edge: '#e08cff', rim: 1.6, fill: 0.16, grain: 0.9, bloom: 1.1, filaments: 1.3, sparkles: 0.6, core: 0.7, hot: '#ff8fd0', deep: '#7a3cff', mist: '#40a8ff', nebula: 1, flow: 0.65 },
  pillars:  { name: 'Pillars', shell: '#245a8f', edge: '#9fe8d8', rim: 1.6, fill: 0.22, grain: 0.6, bloom: 1.05, filaments: 0.9, sparkles: 0.6, core: 0.8, hot: '#ffcc80', deep: '#c86a3a', mist: '#3aa89a', nebula: 1, flow: 0.6 },
  rosette:  { name: 'Rosette', shell: '#4a2fc8', edge: '#ff9ad0', rim: 1.65, fill: 0.20, grain: 0.5, bloom: 1.1, filaments: 0.9, sparkles: 0.65, core: 0.9, hot: '#ffd6a0', deep: '#ff4f7a', mist: '#a05cff', nebula: 1, flow: 0.7 },
};
const LOOKS = {
  blend:  { name: 'Blend', shell: '#2a6cff', edge: '#8f7dff', rim: 1.6, fill: 0.22, grain: 0.55, bloom: 1.0, filaments: 1.0, sparkles: 0.55, core: 0.6, hot: '#ffb347', deep: '#ff3f8e', flow: 0.7, mist: '#ff3f8e', nebula: 0 },
  dusk:   { name: 'Dusk', shell: '#2a66ff', edge: '#9a82ff', rim: 1.65, fill: 0.20, grain: 0.5, bloom: 1.0, filaments: 0.95, sparkles: 0.5, core: 0.75, hot: '#ffb04a', deep: '#ff5a6a', flow: 0.75, mist: '#ff5a6a', nebula: 0 },
  ember:  { name: 'Ember', shell: '#2860ff', edge: '#7c9cff', rim: 1.75, fill: 0.17, grain: 0.45, bloom: 1.05, filaments: 0.85, sparkles: 0.5, core: 0.85, hot: '#ffbe45', deep: '#ff4e33', flow: 0.85, mist: '#ff4e33', nebula: 0 },
  forge:  { name: 'Forge', shell: '#2557ff', edge: '#63c8ff', rim: 1.85, fill: 0.13, grain: 0.4, bloom: 1.1, filaments: 0.7, sparkles: 0.48, core: 0.9, hot: '#ffc53d', deep: '#ff4a1c', flow: 0.95, mist: '#ff4a1c', nebula: 0 },
  aurora: { name: 'Aurora', shell: '#2f5cff', edge: '#a58cff', rim: 1.9, fill: 0.12, grain: 0.4, bloom: 1.15, filaments: 0.7, sparkles: 0.5, core: 1.0, hot: '#ffbf4d', deep: '#ff2f8a', flow: 1.0, mist: '#ff2f8a', nebula: 0 },
  plasma: { name: 'Plasma', shell: '#2554ff', edge: '#63c8ff', rim: 2.0, fill: 0.10, grain: 0.35, bloom: 1.2, filaments: 0.6, sparkles: 0.45, core: 1.0, hot: '#ffc53d', deep: '#ff4a1c', flow: 1.0, mist: '#ff4a1c', nebula: 0 },
  cobalt: { name: 'Cobalt', shell: '#1f4fe0', edge: '#9fd4ff', rim: 1.7, fill: 0.26, grain: 0.6, bloom: 1.0, filaments: 0.9, sparkles: 0.5, core: 0.45, hot: '#ffc06a', deep: '#e0457a', flow: 0.6, mist: '#e0457a', nebula: 0 },
  steel:  { name: 'Steel', shell: '#4a6fae', edge: '#d6e6ff', rim: 1.5, fill: 0.30, grain: 0.7, bloom: 0.9, filaments: 0.7, sparkles: 0.35, core: 0.35, hot: '#ffb85c', deep: '#c84a4a', flow: 0.5, mist: '#c84a4a', nebula: 0 },
};
for (const [k, v] of Object.entries(NEBULA)) if (v) LOOKS[k] = v;
const BASE = { shape: 'B3', water: 0.05, path: 'cruise', speed: 1.0, tail: 1.0, pectoral: 1.0, eye: 1.0 };
const LOOK_KEYS = ['shell', 'edge', 'rim', 'fill', 'grain', 'bloom', 'filaments', 'sparkles', 'core', 'hot', 'deep', 'flow', 'mist', 'nebula'];
const KEYS = ['shape', 'water', ...LOOK_KEYS, 'path', 'speed', 'tail', 'pectoral', 'eye'];
const SHOW = { shark: true, glow: true, stars: true };
const STATES = ['idle', 'listening', 'thinking', 'speaking'];
function refusal(kind) { const e = new Error(`shark-renderer: ${kind}`); e.kind = kind; return e; }

/* ---- glue: one instance per create() ---- */
// deps: { host, shape (checked by shark-shape.js), look (a look id or a partial settings object),
//         onError(kind), onRestored() (the graphics came back after webglcontextlost),
//         onView() (the camera moved: ask the clock for a frame),
//         onSharkClick(event) (a click on the shark's body; shark-shape.js's createSharkTap), log(line) }
// A create that throws after the canvas joined the page takes the canvas out again.
function create(deps) {
  const undo = { release: null };
  try { return build(deps, undo); } catch (e) {
    try { if (undo.release) undo.release(); } catch { /* the reason create failed is thrown below */ }
    throw e;
  }
}
// Why a setLook() call is refused ("water must be a number from 0 to 1"), or null when it is fine.
// water, nebula and sparkles are shares; the other numbers are multipliers (the looks use 0.1 to 2).
const HEX = /^#[0-9a-f]{6}$/i;
const COLOUR_KEYS = ['shell', 'edge', 'hot', 'deep', 'mist'];
const PATHS = ['cruise', 'loop', 'eight'];
const RANGES = { water: [0, 1], nebula: [0, 1], sparkles: [0, 1], pectoral: [0.1, 4], eye: [0.1, 4] };
function lookProblem(n) {
  if (typeof n !== 'object' || Array.isArray(n)) return 'a look must be a name or an object of settings';
  if (n.look !== undefined && !Object.hasOwn(LOOKS, n.look)) return 'look is not one of the looks';
  for (const k of KEYS) {
    if (k === 'shape' || n[k] === undefined) continue;
    if (COLOUR_KEYS.includes(k)) { if (typeof n[k] !== 'string' || !HEX.test(n[k])) return `${k} must be a colour like #2a66ff`; continue; }
    if (k === 'path') { if (!PATHS.includes(n[k])) return `path must be one of ${PATHS.join(', ')}`; continue; }
    const [lo, hi] = RANGES[k] || [0, 4];
    if (!Number.isFinite(n[k]) || n[k] < lo || n[k] > hi) return `${k} must be a number from ${lo} to ${hi}`;
  }
  if (n.show !== undefined) {
    if (n.show === null || typeof n.show !== 'object' || Array.isArray(n.show)) return 'show must be an object of switches';
    for (const k of Object.keys(SHOW)) if (n.show[k] !== undefined && typeof n.show[k] !== 'boolean') return `show.${k} must be true or false`;
  }
  return null;
}
function build(deps, undo) {
const d = deps || {};
if (!d.host || !d.shape) throw refusal('deps-missing');
// glue: the checked inner shape object (shark-shape.js), never the whole file
if (!d.shape.body || !d.shape.fins || !d.shape.pectoral || !d.shape.mouth || !d.shape.gills || !d.shape.eye) throw refusal('shape-not-checked');
// glue: what the approved geometry assumes beyond shark-shape.js's check: exactly five gills (it
// reads gills.s[0..4]), gill angles that open upward, and a mouth corner behind its front (it
// divides by both spans). Anything else would draw NaN holes with no error, so it is refused.
{ const G = d.shape.gills, M = d.shape.mouth;
  if (G.s.length !== 5 || !(G.th[1] > G.th[0]) || !(M.corner > M.front)) throw refusal('shape-unsupported'); }
let S = { ...BASE, ...LOOKS.dusk };
const show = { ...SHOW };
const PRESENCE = 0.5;   // size and line strength of the approved design
let SH = d.shape;

/* ---- approved: geometry (source 300-565) ---- */
/* ------------------------------------------------------------------ geometry built from the shape data */
const LB = 3.2;
const sm = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
function interp(xs, arr, s) {
  if (s <= xs[0]) return arr[0]; if (s >= xs[xs.length - 1]) return arr[arr.length - 1];
  let i = 0; while (xs[i + 1] < s) i++;
  const h = xs[i + 1] - xs[i], t = (s - xs[i]) / h;
  const m = k => { const a = Math.max(k - 1, 0), b = Math.min(k + 1, xs.length - 1); return (arr[b] - arr[a]) / (xs[b] - xs[a]); };
  const m0 = m(i) * h, m1 = m(i + 1) * h, t2 = t * t, t3 = t2 * t;
  return Math.max(0, (2 * t3 - 3 * t2 + 1) * arr[i] + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * arr[i + 1] + (t3 - t2) * m1);
}
function prof(s) {
  const b = SH.body, top = interp(b.s, b.top, s), bot = interp(b.s, b.bot, s);
  return { top, bot, w: 0.5 * (top + bot) * interp(b.s, b.wr, s) };
}
const sideTh = th => Math.atan2(Math.sin(th), Math.abs(Math.cos(th)));
const gillS = (k, t) => SH.gills.s[k] + 0.006 * (1 - t) + 0.004 * Math.sin(Math.PI * t);
const gillTh = k => [SH.gills.th[0] + 0.03 * k, SH.gills.th[1] - 0.02 * k];
function detail(s, th) {
  const a = sideTh(th); let m = 1;
  for (let k = 0; k < 5; k++) {
    const [ta, tb] = gillTh(k), t = (a - ta) / (tb - ta);
    if (t <= 0 || t >= 1) continue;
    const sc = gillS(k, t), taper = Math.pow(Math.sin(Math.PI * t), 0.35);
    m -= 0.06 * Math.exp(-(((s - sc) / 0.0028) ** 2)) * taper;
    m += 0.022 * Math.exp(-(((s - sc - 0.006) / 0.003) ** 2)) * taper;
  }
  m -= 0.04 * Math.exp(-1.4 * (((s - SH.eye.s) / 0.016) ** 2 + ((a - SH.eye.th) / 0.22) ** 2));
  m += 0.03 * Math.exp(-(((s - SH.eye.s + 0.006) / 0.035) ** 2 + ((a - SH.eye.th - 0.42) / 0.12) ** 2));   // brow ridge
  return m;
}
function sec(s, th, inset = 1) {
  const p = prof(s), sy = Math.sin(th), cz = Math.cos(th), e = 2 / 2.15;
  const y = Math.sign(sy) * Math.pow(Math.abs(sy), e) * (sy >= 0 ? p.top : p.bot);
  let z = Math.sign(cz) * Math.pow(Math.abs(cz), e) * p.w;
  const keel = sm(0.86, 0.91, s) * (1 - sm(0.955, 0.99, s));
  z += Math.sign(cz) * keel * 0.010 * Math.exp(-(sy * sy) / 0.012);
  const m = detail(s, th) * inset;
  return [y * LB * m, z * LB * m];
}
const X = s => LB * (0.5 - s);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
function surf(s, th, inset = 1) { const [y, z] = sec(s, th, inset); return V(X(s), y, z); }
function spread(s) { const M = SH.mouth; if (s <= M.front) return 0; const t = Math.min((s - M.front) / (M.corner - M.front), 1); return M.spread * Math.pow(t, 0.4); }
function jawW(s) { const c = SH.mouth.corner; return 1 - sm(c - 0.012, c + 0.04, s); }
function jawAt(p) {
  const s = 0.5 - p.x / LB; if (s > SH.mouth.corner + 0.05) return 0;
  const th = Math.atan2(p.y, p.z), d = Math.abs(Math.atan2(Math.sin(th + Math.PI / 2), Math.cos(th + Math.PI / 2)));
  return d < spread(s) - 0.002 ? jawW(s) : 0;
}
const hingeFor = () => new THREE.Vector2(X(SH.mouth.corner + 0.025), -0.35 * prof(SH.mouth.corner + 0.025).bot * LB);

// Body: two grids split along the lip line so the jaw can part slightly. No mouth pocket, no teeth meshes:
// the mouth is a line of light and the teeth are short strokes of light.
function bodyGeometry(MU = 56, ML = 18) {
  const ss = []; let s = 0.003;
  while (s < 0.999) { ss.push(s); s += s < 0.4 ? 0.0026 : s < 0.9 ? 0.0062 : 0.004; }
  ss.push(1);
  const pos = [], aY = [], aE = [], aJ = [], idx = [], grids = [];
  for (const part of ['up', 'lo']) {
    const base = pos.length / 3, cols = part === 'up' ? MU : ML;
    for (const s of ss) {
      const sp = spread(s);
      for (let j = 0; j <= cols; j++) {
        const th = part === 'up' ? (-Math.PI / 2 + sp) + (2 * Math.PI - 2 * sp) * (j / cols) : (-Math.PI / 2 - sp) + 2 * sp * (j / cols);
        const v = surf(s, th); pos.push(v.x, v.y, v.z); aY.push(Math.sin(th)); aE.push(1); aJ.push(part === 'lo' ? jawW(s) : 0);
      }
    }
    for (let i = 0; i < ss.length - 1; i++) for (let j = 0; j < cols; j++) {
      const a = base + i * (cols + 1) + j, b = a + 1, c = a + cols + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    grids.push({ base, cols });
  }
  const up = grids[0], lo = grids[1], R = ss.length;
  const tip = pos.length / 3; pos.push(X(0), 0, 0); aY.push(0); aE.push(1); aJ.push(0);
  for (let j = 0; j < up.cols; j++) idx.push(tip, up.base + j, up.base + j + 1);
  const end = pos.length / 3; pos.push(X(1), 0, 0); aY.push(0); aE.push(1); aJ.push(0);
  for (const g of grids) { const last = g.base + (R - 1) * (g.cols + 1); for (let j = 0; j < g.cols; j++) idx.push(end, last + j + 1, last + j); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aY', new THREE.Float32BufferAttribute(aY, 1));
  geo.setAttribute('aEdge', new THREE.Float32BufferAttribute(aE, 1));
  geo.setAttribute('aJaw', new THREE.Float32BufferAttribute(aJ, 1));
  geo.setIndex(idx); geo.computeVertexNormals();
  const n = geo.attributes.normal;
  for (let i = 0; i < R; i++) for (const [a, b] of [[up.base + i * (up.cols + 1), lo.base + i * (lo.cols + 1) + lo.cols], [up.base + i * (up.cols + 1) + up.cols, lo.base + i * (lo.cols + 1)]]) {
    const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b), l = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / l, y / l, z / l); n.setXYZ(b, x / l, y / l, z / l);
  }
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 6);
  return geo;
}
function loft(lead, trail, { nu = 10, nv = 26, thick = 0.012, yTag = 0.2 } = {}) {
  const pos = [], aY = [], aE = [], idx = [];
  const span = lead(0).distanceTo(lead(1));
  let lastN = V(0, 0, 1);
  const rows = [];
  for (let j = 0; j <= nv; j++) {
    const v = j / nv, L = lead(v), Tr = trail(v);
    const dv = lead(Math.min(v + 0.02, 1)).sub(lead(Math.max(v - 0.02, 0)));
    const ch = Tr.clone().sub(L);
    const n = new THREE.Vector3().crossVectors(ch, dv);
    if (n.lengthSq() > 1e-10) { n.normalize(); lastN = n; } else n.copy(lastN);
    rows.push({ v, L, Tr, n, cl: ch.length() });
  }
  for (const side of [1, -1]) {
    const base = pos.length / 3;
    for (const r of rows) for (let i = 0; i <= nu; i++) {
      const u = i / nu, p = r.L.clone().lerp(r.Tr, u);
      p.addScaledVector(r.n, thick * Math.pow(Math.sin(Math.PI * u), 0.7) * (1 - r.v * r.v) * side);
      pos.push(p.x, p.y, p.z); aY.push(yTag);
      aE.push(Math.min(u * r.cl, (1 - u) * r.cl, (1 - r.v) * span) / LB);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = base + j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
      if (side > 0) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aY', new THREE.Float32BufferAttribute(aY, 1));
  g.setAttribute('aEdge', new THREE.Float32BufferAttribute(aE, 1));
  g.setAttribute('aJaw', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3), 1));
  g.setIndex(idx); g.computeVertexNormals();
  return { g, lead, trail };
}
function traced(pts, z = () => 0) {
  const curve = new THREE.CatmullRomCurve3(pts.map(([s, h]) => V(X(s), h * LB, 0)), false, 'centripetal');
  return v => { const p = curve.getPointAt(Math.min(Math.max(v, 0), 1)); p.z = z(v); return p; };
}
const FWD = V(1, 0, 0), BACK = V(-1, 0, 0);
const bowed = (a, b, dir, amt, pw = 1) => v => a.clone().lerp(b, v).addScaledVector(dir, amt * Math.pow(Math.sin(Math.PI * v), pw));
function finSet(pectScale) {
  const F = SH.fins, P = SH.pectoral, f = [], w = s => prof(s).w * LB;
  for (const side of [1, -1]) {                                   // pectorals: set low behind the gills, swept back, drooping
    const rl = V(X(P.s0), P.h * LB, side * 0.80 * w(P.s0)), rt = V(X(P.s1), (P.h + 0.012) * LB, side * 0.70 * w(P.s1));
    const dir = V(P.dir[0], P.dir[1], side * P.dir[2]).normalize();
    const tip = rl.clone().addScaledVector(dir, P.length * pectScale * LB);
    f.push({ name: 'pectoral', ...loft(bowed(rl, tip, V(0.8, 0.2, 0).normalize(), 0.016 * LB, 1), bowed(rt, tip, BACK, P.broad * LB * pectScale, 0.6), { thick: 0.007 * LB, yTag: 0.2 }) });
    const zp = v => side * (0.30 * w(0.74) + 0.018 * LB * v);
    f.push({ name: 'pelvic', ...loft(traced(F.pelvicLead, zp), traced(F.pelvicTrail, zp), { nu: 6, nv: 10, thick: 0.003 * LB, yTag: -0.8 }) });
  }
  f.push({ name: 'dorsal', ...loft(traced(F.dorsalLead), traced(F.dorsalTrail), { thick: 0.0055 * LB, yTag: 0.9 }) });
  f.push({ name: 'dorsal2', ...loft(traced(F.d2Lead), traced(F.d2Trail), { nu: 5, nv: 8, thick: 0.003 * LB, yTag: 0.9 }) });
  f.push({ name: 'anal', ...loft(traced(F.analLead), traced(F.analTrail), { nu: 5, nv: 8, thick: 0.003 * LB, yTag: -0.8 }) });
  f.push({ name: 'caudal', ...loft(traced(F.upperLead), traced(F.upperTrail), { thick: SH.tailThick * LB, yTag: 0.6 }) });
  f.push({ name: 'caudal', ...loft(traced(F.lowerLead), traced(F.lowerTrail), { thick: SH.tailThick * LB, yTag: -0.2 }) });
  return f;
}
function seam(s, side, off = 0) { return surf(s, -Math.PI / 2 + side * (spread(s) + off)); }
function rand(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// Three line sets: inner threads, anatomy creases (gills, lips, eye, keel, fin edges), and teeth strokes.
function lineSets(fins) {
  const R = rand(11), inner = [], crease = [], teethL = [];
  const add = (set, pts, I, jaw = null) => { if (pts.length > 1) set.push({ pts, I, seed: R(), jaw }); };
  const curve = (set, f, n, I, jaw) => { const pts = []; for (let i = 0; i <= n; i++) pts.push(f(i / n)); add(set, pts, I, jaw); };
  const mirror = th => Math.PI - th;
  const M = SH.mouth;
  for (const sd of [1, -1]) {
    const Tm = th => sd > 0 ? th : mirror(th);
    for (let k = 0; k < 5; k++) curve(crease, t => { const [ta, tb] = gillTh(k); return surf(gillS(k, t) + 0.004, Tm(lerp(ta, tb, t)), 1.004); }, 22, 1.0);
    curve(crease, t => surf(lerp(0.30, 0.97, t), Tm(0.05), 0.995), 70, 0.35);                                                       // lateral line
    curve(crease, t => { const ph = t * Math.PI * 2; return surf(SH.eye.s + 0.016 * Math.cos(ph), Tm(SH.eye.th + 0.26 * Math.sin(ph)), 1.0); }, 28, 0.8);
    curve(crease, t => surf(lerp(SH.eye.s - 0.04, SH.eye.s + 0.03, t), Tm(SH.eye.th + 0.42 - 0.05 * Math.sin(Math.PI * t)), 1.02), 16, 0.5);
    curve(crease, t => surf(0.030 + 0.014 * t, Tm(-0.70 + 0.25 * Math.sin(Math.PI * t)), 1.0), 8, 0.45);                          // nostril
    curve(crease, t => surf(lerp(0.865, 0.965, t), Tm(0.0), 1.03), 16, 0.7);                                                         // keel
    // teeth: short strokes of light along both lips, longest at the front; lower front teeth tilt forward
    for (const jaw of ['up', 'lo']) {
      const n = jaw === 'up' ? 11 : 10;
      for (let k = 0; k < n; k++) {
        const jit = (((k * 7919 + (sd > 0 ? 3 : 11) + (jaw === 'up' ? 0 : 5)) % 17) / 17) - 0.5;
        const u = (k + 0.5 + 0.3 * jit) / n, s = M.front + 0.004 + (M.corner - 0.02 - M.front) * Math.pow(u, 1.15);
        const th = -Math.PI / 2 + sd * (spread(s) + (jaw === 'up' ? 0.015 : -0.015));
        const P = surf(s, th, 0.99), N = V(0, Math.sin(th), Math.cos(th)).normalize();
        const len = LB * (0.010 - 0.005 * u) * (0.75 + 0.5 * (jit + 0.5));
        const dir = (jaw === 'up' ? V(-0.1 + 0.25 * jit, -1, 0) : V(0.6 * (1 - u) + 0.25 * jit, 1, 0)).addScaledVector(N, 0.25).normalize();
        add(teethL, [P, P.clone().addScaledVector(dir, len)], 1.0, jaw === 'lo' ? 'lo' : 0);
      }
    }
  }
  const lip = off => t => { const a = -1 + 2 * t, sd = a >= 0 ? 1 : -1, s = M.front + (M.corner + 0.004 - M.front) * Math.abs(a); return seam(s, sd, off); };
  curve(crease, lip(0.006), 70, 1.0, 0);
  curve(crease, lip(-0.006), 70, 0.8, 'lo');
  curve(crease, t => surf(lerp(0.10, 0.45, t), Math.PI / 2, 1.0), 40, 0.3);
  for (const f of fins) { curve(crease, f.lead, 28, 0.95); curve(crease, f.trail, 28, 0.75); }
  curve(inner, t => { const s = lerp(0.05, 1.0, t); return V(X(s), prof(s).top * LB * 0.1, 0); }, 80, 0.55);
  for (let s = 0.10; s < 0.98; s += 0.022) { const h = (prof(s).top + prof(s).bot) * 0.5 * LB * 0.22; add(inner, [V(X(s), -h * 0.6, 0), V(X(s), h * 1.4, 0)], 0.35); }
  for (let s = 0.40; s < 0.72; s += 0.045) for (const sd of [1, -1]) curve(inner, t => surf(s + 0.012 * Math.sin(Math.PI * t), sd > 0 ? lerp(-0.9, 0.95, t) : mirror(lerp(-0.9, 0.95, t)), 0.88), 14, 0.22);
  const walk = (s, th, steps, I, depth) => {
    const pts = []; let ds = (R() < 0.5 ? 1 : -1) * 0.006, dth = (R() - 0.5) * 0.06;
    for (let i = 0; i < steps && s > 0.18 && s < 0.97; i++) {
      pts.push(surf(s, th, 0.955)); dth += (R() - 0.5) * 0.08; dth *= 0.92; ds += (R() - 0.5) * 0.002; s += ds; th += dth;
      if (depth < 2 && R() < 0.06) walk(s, th + (R() - 0.5) * 0.5, Math.floor(steps * 0.5), I * 0.8, depth + 1);
    }
    add(inner, pts, I);
  };
  for (let i = 0; i < 70; i++) walk(0.2 + R() * 0.72, R() * Math.PI * 2, 18 + Math.floor(R() * 26), 0.3 + R() * 0.55, 0);
  for (const f of fins) {
    const big = ['pectoral', 'dorsal', 'caudal'].includes(f.name), n = big ? 7 : 2;
    for (let k = 1; k <= n; k++) { const u = k / (n + 1); curve(inner, v => f.lead(lerp(0.04, 0.96, v)).lerp(f.trail(lerp(0.04, 0.96, v)), u), 16, 0.42); }
  }
  return [inner, crease, teethL].map(lines => {
    const pos = [], aT = [], aSeed = [], aI = [], aJ = [];
    for (const L of lines) {
      let total = 0; const d = [0];
      for (let i = 1; i < L.pts.length; i++) { total += L.pts[i].distanceTo(L.pts[i - 1]); d.push(total); }
      for (let i = 1; i < L.pts.length; i++) for (const k of [i - 1, i]) {
        const p = L.pts[k]; pos.push(p.x, p.y, p.z); aT.push(d[k] / LB); aSeed.push(L.seed); aI.push(L.I);
        aJ.push(L.jaw === 'lo' ? jawW(0.5 - p.x / LB) : L.jaw === 0 ? 0 : jawAt(p));
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
    g.setAttribute('aT', new THREE.Float32BufferAttribute(aT, 1));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(aSeed, 1));
    g.setAttribute('aI', new THREE.Float32BufferAttribute(aI, 1));
    g.setAttribute('aJaw', new THREE.Float32BufferAttribute(aJ, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 6);
    return g;
  });
}
const SPARK_MAX = 3600;
function sparkleGeometry(fins) {
  const R = rand(5), pos = [], aSeed = [], aR = [], aJ = [];
  for (let i = 0; i < SPARK_MAX; i++) {
    let p;
    if (R() < 0.80) {
      let s; do { s = R(); } while (R() > (prof(s).top + prof(s).bot) / 0.2 + 0.08);
      p = surf(s, R() * Math.PI * 2, 0.97 + R() * 0.05); aR.push(0.92 + R() * 0.28);
    } else {
      const f = fins[Math.floor(R() * fins.length)], v = Math.pow(R(), 0.8);
      p = f.lead(v).lerp(f.trail(v), R()); aR.push(1);
    }
    pos.push(p.x, p.y, p.z); aSeed.push(R()); aJ.push(jawAt(p));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(aSeed, 1));
  g.setAttribute('aR', new THREE.Float32BufferAttribute(aR, 1));
  g.setAttribute('aJaw', new THREE.Float32BufferAttribute(aJ, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 6);
  return g;
}
function coreStreamGeometry(n = 700) {
  const R = rand(9), ph = [], ang = [], rad = [], pos = [];
  for (let i = 0; i < n; i++) { ph.push(R()); ang.push(R() * Math.PI * 2); rad.push(Math.sqrt(R()) * 0.62); pos.push(0, 0, 0); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aPh', new THREE.Float32BufferAttribute(ph, 1));
  g.setAttribute('aAng', new THREE.Float32BufferAttribute(ang, 1));
  g.setAttribute('aRad', new THREE.Float32BufferAttribute(rad, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 6);
  return g;
}
function dustGeometry(n = 380) {
  const R = rand(3), pos = [], seed = [];
  for (let i = 0; i < n; i++) { pos.push(R(), R(), R()); seed.push(R()); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 20);
  return g;
}

/* ---- approved: shaders (source 568-776) ---- */
const U = {
  uTime: { value: 0 }, uPhase: { value: 0 }, uAmp: { value: 1 }, uTurn: { value: 0 }, uLB: { value: LB },
  uGape: { value: 0.02 }, uHinge: { value: new THREE.Vector2() },
  uShell: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() }, uRim: { value: 1.6 }, uFill: { value: 0.2 }, uGrain: { value: 0.5 }, uFinEdge: { value: 0.55 },
  uBright: { value: 1 }, uCore: { value: 0.5 }, uMist: { value: new THREE.Color() }, uNebula: { value: 0 }, uHot: { value: new THREE.Color() }, uDeep: { value: new THREE.Color() },
  uFlowT: { value: 0 }, uThink: { value: 0 }, uListen: { value: 0 }, uSpeak: { value: 0 }, uVoice: { value: 0 },
  uTwinkle: { value: 1 }, uPR: { value: 1 }, uSparkA: { value: 1 }, uDef: { value: 0 }, uDustA: { value: 1 },
  uProfH: { value: new Array(33).fill(0) }, uProfW: { value: new Array(33).fill(0) }, uWater: { value: 0 },
  uDust: { value: new THREE.Vector3() },
  uBg0: { value: new THREE.Color('#0a1a42') }, uBg1: { value: new THREE.Color('#020611') },
  uBgL0: { value: new THREE.Color('#3a7bbf') }, uBgL1: { value: new THREE.Color('#0f3163') },
};
const SWIM = /* glsl */`
uniform float uPhase; uniform float uAmp; uniform float uTurn; uniform float uLB; uniform float uGape; uniform vec2 uHinge;
float swEnv(float s){ float e = smoothstep(0.32, 1.05, s); return 0.006 + 0.088*e*e + 0.02*smoothstep(1.0, 1.2, s); }
float swD(float s){ return uLB*( uAmp*swEnv(s)*sin(uPhase - 3.9*s) + uTurn*0.5*pow(max(s - 0.25, 0.0), 2.0) ); }
vec3 jawP(vec3 p, inout vec3 n, float w){
  float a = -uGape*w; float c = cos(a), s = sin(a);
  vec2 d = p.xy - uHinge;
  n.xy = vec2(n.x*c - n.y*s, n.x*s + n.y*c);
  return vec3(uHinge + vec2(d.x*c - d.y*s, d.x*s + d.y*c), p.z);
}
vec3 swimP(vec3 p, inout vec3 n){
  float s = 0.5 - p.x/uLB;
  float d = swD(s);
  float sl = (swD(s + 0.004) - d)/(0.004*uLB);
  float a = atan(sl); float ca = cos(a), sa = sin(a);
  n = vec3(n.x*ca + n.z*sa, n.y, -n.x*sa + n.z*ca);
  return vec3(p.x + p.z*sa, p.y, d + p.z*ca);
}`;
const NOISE = /* glsl */`
// hash3 and vnoise: 3D value noise credited to Inigo Quilez, as the approved page has it. Its source
// and licence are not yet confirmed from a primary source (THIRD-PARTY-NOTICES.md, "Shark noise").
float hash3(vec3 p){ p = fract(p*0.3183099 + 0.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x + p.y + p.z)); }
float vnoise(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f*f*(3.0 - 2.0*f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++){ s += a*vnoise(p); p = p*2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }`;
const shellVS = SWIM + NOISE + /* glsl */`
attribute float aY; attribute float aEdge; attribute float aJaw;
uniform float uCoreScale; uniform float uFlowT; uniform float uTime;
varying vec3 vN; varying vec3 vV; varying vec3 vWN; varying vec3 vP; varying float vS; varying float vY; varying float vEdge; varying float vG;
void main(){
  vec3 n = normal; vec3 p0 = position; p0.yz *= uCoreScale;
  p0 = jawP(p0, n, aJaw);
  vec3 p = swimP(p0, n);
  vP = position; vS = 0.5 - position.x/uLB; vY = aY; vEdge = aEdge;
#ifdef CORE
  vec3 q = position*vec3(1.1, 2.6, 2.6); q.x += uFlowT*6.0;
  float w = fbm(q*0.9 + vec3(0.0, uTime*0.07, 0.0));
  vG = fbm(q + 1.8*vec3(w, w*0.6, -w*0.8));
#else
  vG = fbm(position*vec3(2.2, 4.0, 4.0));
#endif
  vec4 wp = modelMatrix*vec4(p, 1.0); vWN = normalize(mat3(modelMatrix)*n);
  vec4 mv = viewMatrix*wp;
  vN = normalize(normalMatrix*n); vV = -mv.xyz;
  gl_Position = projectionMatrix*mv;
}`;
const VARY = `varying vec3 vN; varying vec3 vV; varying vec3 vWN; varying vec3 vP; varying float vS; varying float vY; varying float vEdge; varying float vG;\n`;
const shellFS = VARY + /* glsl */`
uniform vec3 uShell; uniform vec3 uEdge; uniform float uRim; uniform float uFill; uniform float uGrain; uniform float uBright; uniform float uFinEdge;
uniform float uTime; uniform float uThink; uniform float uListen; uniform float uDef;
void main(){
  vec3 n = normalize(vN); vec3 v = normalize(vV);
  float ndv = abs(dot(n, v));
  float fr = pow(1.0 - ndv, 2.4);
  float back = mix(smoothstep(-0.1, 0.95, vY), smoothstep(-0.30, -0.08, vY), uDef);   // darker back over a pale belly
  float g = vG;
  float vein = pow(1.0 - abs(sin(g*26.0)), 14.0)*uGrain;
  float fill = uFill*(0.65 + 0.55*(1.0 - back))*(0.75 + 0.5*g);
  vec3 col = uShell*fill*0.30;
  col += mix(uShell*1.2, uEdge*1.4, smoothstep(0.15, 0.85, fr))*fr*uRim;
  col += mix(uShell, uEdge, 0.5)*vein*(0.35 + 0.65*fr)*0.6;
  float fin = 1.0 - smoothstep(0.0, 0.010 - 0.004*uDef, vEdge);
  col += uEdge*fin*uFinEdge*uRim;
  col += uShell*step(vEdge, 0.999)*(0.08 + 0.45*uFill)*(0.6 + 0.4*g);
  float key = clamp(normalize(vWN).y*0.5 + 0.5, 0.0, 1.0);
  col *= mix(1.0, 0.55 + 0.75*key, uDef*0.5);
  float band = pow(0.5 + 0.5*sin(6.2832*(vS*1.5 - uTime*1.0)), 10.0)*uThink;
  col += uEdge*band*0.22;
  float wave = pow(0.5 + 0.5*sin(6.2832*(vS*1.1 + uTime*0.55)), 12.0)*uListen;
  col += uEdge*wave*fr*0.9;
  gl_FragColor = vec4(col*uBright, 1.0);
}`;
const coreFS = VARY + /* glsl */`
uniform vec3 uHot; uniform vec3 uDeep; uniform vec3 uEdge; uniform vec3 uMist; uniform float uNebula; uniform float uCore; uniform float uTime;
uniform float uThink; uniform float uSpeak; uniform float uVoice; uniform float uBright;
void main(){
  vec3 n = normalize(vN); vec3 v = normalize(vV); float ndv = abs(dot(n, v));
  float r = pow(1.0 - abs(2.0*vG - 1.0), 2.6);
  float gas = pow(1.0 - r, 1.6)*smoothstep(0.25, 0.75, vG);                 // nebula: a soft cloud of a third colour between the bright filaments
  float mask = smoothstep(0.16, 0.30, vS)*(1.0 - smoothstep(0.62, 0.9, vS));
  float e = uCore*(1.0 + 0.9*uVoice*uSpeak);
  vec3 col = mix(uDeep, uHot, smoothstep(0.15, 0.7, r))*(0.08 + 1.0*r);
  col += uHot*pow(r, 10.0)*0.5;
  col += uMist*gas*0.30*uNebula;
  col *= e*mask*(0.3 + 0.7*ndv);
  float band = pow(0.5 + 0.5*sin(6.2832*(vS*1.5 - uTime*1.0)), 10.0)*uThink;
  vec3 bandCol = mix(uEdge, mix(uDeep, uHot, 0.6), clamp(uCore*2.0, 0.0, 1.0));
  col += bandCol*band*mask*(0.35 + 0.6*uCore)*(0.3 + 0.7*ndv);
  gl_FragColor = vec4(col*uBright, 1.0);
}`;
const lineVS = SWIM + /* glsl */`
attribute float aT; attribute float aSeed; attribute float aI; attribute float aJaw;
varying float vT; varying float vSeed; varying float vI; varying float vS;
void main(){
  vec3 n = normal; vec3 p = jawP(position, n, aJaw); p = swimP(p, n);
  vT = aT; vSeed = aSeed; vI = aI; vS = 0.5 - position.x/uLB;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(p, 1.0);
}`;
const lineFS = /* glsl */`
uniform vec3 uShell; uniform vec3 uEdge; uniform float uMul; uniform float uTime; uniform float uThink; uniform float uListen; uniform float uBright; uniform float uTwinkle; uniform float uPulse; uniform float uWhite;
varying float vT; varying float vSeed; varying float vI; varying float vS;
void main(){
  float p = fract(vT*1.6 - uTime*(0.10 + 0.30*uThink) + vSeed);
  float pulse = exp(-pow((p - 0.5)*16.0, 2.0))*uTwinkle*uPulse;
  vec3 base = mix(mix(uShell, uEdge, 0.4)*1.1 + vec3(0.10, 0.12, 0.16), vec3(0.9, 0.95, 1.0), uWhite);
  float lis = uListen*0.6*(1.0 - smoothstep(0.0, 0.6, vS));
  gl_FragColor = vec4(base*vI*uMul*0.45*(0.35 + 1.8*pulse + lis)*uBright, 1.0);
}`;
const sparkVS = SWIM + /* glsl */`
attribute float aSeed; attribute float aR; attribute float aJaw;
uniform float uTime; uniform float uPR; uniform float uTwinkle; uniform float uListen;
varying float vTw; varying float vSeed;
void main(){
  vec3 p = position; p.yz *= mix(aR, 1.0, uListen*0.85);
  vec3 n = vec3(0.0, 1.0, 0.0); p = jawP(p, n, aJaw); p = swimP(p, n);
  float tw = pow(0.5 + 0.5*sin(uTime*(0.5 + aSeed*1.8) + aSeed*40.0), 12.0)*uTwinkle;
  vTw = tw; vSeed = aSeed;
  vec4 mv = modelViewMatrix*vec4(p, 1.0);
  gl_PointSize = (1.7 + 9.0*tw)*uPR*(7.0/-mv.z);
  gl_Position = projectionMatrix*mv;
}`;
const sparkFS = /* glsl */`
uniform vec3 uEdge; uniform vec3 uMist; uniform vec3 uHot; uniform float uNebula; uniform float uBright; uniform float uSparkA;
varying float vTw; varying float vSeed;
void main(){
  vec2 c = gl_PointCoord - 0.5; float d = length(c)*2.0;
  float a = exp(-d*d*7.0);
  float star = (exp(-abs(c.x)*60.0)*exp(-abs(c.y)*5.0) + exp(-abs(c.y)*60.0)*exp(-abs(c.x)*5.0))*vTw;
  vec3 tint = vSeed < 0.30 ? uMist : (vSeed < 0.42 ? uHot : uEdge);       // nebula: stars in three colours
  vec3 col = mix(mix(uEdge, tint, uNebula)*0.8 + 0.25, vec3(1.0), 0.3 + 0.7*vTw)*(0.16 + 1.5*vTw)*(a + star*1.4);
  gl_FragColor = vec4(col*uBright*uSparkA, 1.0);
}`;
const streamVS = SWIM + /* glsl */`
attribute float aPh; attribute float aAng; attribute float aRad;
uniform float uProfH[33]; uniform float uProfW[33];
uniform float uFlowT; uniform float uTime; uniform float uCore; uniform float uSpeak; uniform float uVoice; uniform float uPR;
varying float vI; varying float vHot;
float profAt(float s, bool hh){ float f = clamp(s, 0.0, 1.0)*31.999; int i = int(floor(f)); float t = f - float(i);
  return hh ? mix(uProfH[i], uProfH[i + 1], t) : mix(uProfW[i], uProfW[i + 1], t); }
void main(){
  float s = 0.18 + 0.62*fract(aPh + uFlowT*1.4);
  float ang = aAng + s*7.0 + uTime*0.15;
  vec3 p = vec3(uLB*(0.5 - s), sin(ang)*profAt(s, true)*aRad - 0.01*uLB, cos(ang)*profAt(s, false)*aRad);
  vec3 n = vec3(0.0, 1.0, 0.0); p = swimP(p, n);
  vI = smoothstep(0.18, 0.30, s)*(1.0 - smoothstep(0.62, 0.8, s))*uCore*(1.0 + uVoice*uSpeak);
  vHot = 1.0 - aRad/0.62;
  vec4 mv = modelViewMatrix*vec4(p, 1.0);
  gl_PointSize = (2.5 + 3.0*vHot)*uPR*(7.0/-mv.z);
  gl_Position = projectionMatrix*mv;
}`;
const streamFS = /* glsl */`
uniform vec3 uHot; uniform vec3 uDeep; uniform float uBright;
varying float vI; varying float vHot;
void main(){ vec2 c = gl_PointCoord - 0.5; float a = exp(-dot(c, c)*22.0);
  gl_FragColor = vec4(mix(uDeep, uHot, vHot)*a*vI*0.8*uBright, 1.0); }`;
const dustVS = /* glsl */`
attribute float aSeed; uniform vec3 uDust; uniform float uPR; uniform float uTime; uniform float uDustA;
varying float vA;
void main(){
  vec3 box = vec3(16.0, 9.0, 12.0);
  vec3 p = mod(position*box + uDust + vec3(0.0, uTime*0.02*(0.5 + aSeed), 0.0), box) - box*0.5;
  p.z += 0.5;
  vec4 mv = modelViewMatrix*vec4(p, 1.0);
  float near = smoothstep(4.5, 2.0, -mv.z);
  vA = (0.10 + 0.25*aSeed)*smoothstep(16.0, 6.0, -mv.z)*uDustA*(1.0 - 0.6*near);
  gl_PointSize = (1.2 + 2.0*aSeed)*uPR*(8.0/-mv.z)*(1.0 + 2.5*near*(uDustA - 1.0));
  gl_Position = projectionMatrix*mv;
}`;
const dustFS = /* glsl */`
varying float vA; void main(){ vec2 c = gl_PointCoord - 0.5; float a = exp(-dot(c, c)*18.0);
  gl_FragColor = vec4(vec3(0.55, 0.75, 1.0)*a*vA, 1.0); }`;
const bgVS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }`;
const bgFS = /* glsl */`
uniform vec3 uBg0; uniform vec3 uBg1; uniform vec3 uBgL0; uniform vec3 uBgL1; uniform float uWater; uniform float uTime; varying vec2 vUv;
void main(){
  vec2 p = vUv - vec2(0.5, 0.62);
  float r = length(p*vec2(1.0, 1.35));
  vec3 c0 = mix(uBg0, uBgL0, uWater), c1 = mix(uBg1, uBgL1, uWater);
  vec3 c = mix(c0, c1, smoothstep(0.0, 0.85, r));
  c = mix(c, c*0.55, smoothstep(0.55, 0.0, vUv.y)*uWater);
  float sh = 0.5 + 0.5*sin(vUv.x*8.0 + 2.0*sin(vUv.x*2.7 + uTime*0.05) + uTime*0.025);
  c += c0*(0.30 + 0.25*uWater)*pow(sh, 7.0)*smoothstep(0.25, 1.0, vUv.y);
  gl_FragColor = vec4(c, 1.0);
}`;
const eyeVS = SWIM + /* glsl */`
attribute float aSide;
varying vec3 vN; varying vec3 vV; varying float vFacing;
void main(){ vec3 n = normal; vec3 p = swimP(position, n); vec4 mv = modelViewMatrix*vec4(p, 1.0);
  vN = normalize(normalMatrix*n); vV = -mv.xyz; gl_Position = projectionMatrix*mv;
  vec3 ov = normalize(normalMatrix*vec3(0.0, 0.0, aSide)); vFacing = dot(ov, normalize(-mv.xyz)); }`;
const eyeFS = /* glsl */`
uniform vec3 uEdge; uniform float uBright; uniform float uListen; uniform float uDef; varying vec3 vN; varying vec3 vV; varying float vFacing;
void main(){ if (vFacing < -0.05) discard;
  vec3 n = normalize(vN), v = normalize(vV); float ndv = abs(dot(n, v));
  float ring = smoothstep(0.30, 0.12, ndv)*smoothstep(0.0, 0.08, ndv);
  vec3 L = normalize(vec3(0.3, 0.8, 0.6)); float spec = pow(max(dot(reflect(-v, n), L), 0.0), 160.0);
  vec3 col = vec3(0.003, 0.005, 0.012) + uEdge*ring*(0.5 + 0.4*uListen)*(1.0 - 0.4*uDef) + vec3(0.8, 0.9, 1.0)*spec*0.7;
  gl_FragColor = vec4(col*uBright, 1.0); }`;

/* ---- glue: canvas, context, refusals (replaces source 779-786) ---- */
const canvas = document.createElement('canvas');
canvas.className = 'mk-shark-canvas';
canvas.setAttribute('aria-hidden', 'true');
const ctxOptions = { alpha: false, antialias: false, powerPreference: 'high-performance' };
let context = null;
try { context = canvas.getContext('webgl2', ctxOptions); } catch { context = null; }
if (!context) throw refusal('webgl-unavailable');
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, context, ...ctxOptions }); } catch { throw refusal('webgl-unavailable'); }
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (typeof d.onError === 'function') d.onError('webgl-context-lost'); });
// glue: the graphics came back after a reset; app.js starts a new renderer (shark-shape.js createSharkRecovery).
canvas.addEventListener('webglcontextrestored', () => { if (typeof d.onRestored === 'function') d.onRestored(); });
renderer.toneMapping = THREE.NoToneMapping;
// glue: a shader the GPU won't compile does not throw from render(); report it, never a blank stage.
// Setting the hook stops Three.js's own console.error, so the GPU's compile log goes there here.
renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
  const one = (s) => `${gl.getShaderParameter(s, gl.COMPILE_STATUS) ? 'compiled' : 'did not compile'}, ${gl.getShaderInfoLog(s) || 'no log'}`;
  try { console.error(`shark-renderer: shader-failed: ${gl.getProgramInfoLog(program) || 'no log'} | vertex: ${one(vertex)} | fragment: ${one(fragment)}`); } catch { /* the kind below still reports it */ }
  if (typeof d.onError === 'function') d.onError('shader-failed');
};
undo.release = () => { canvas.remove(); renderer.dispose(); };
d.host.appendChild(canvas);

/* ---- approved: scene, passes, materials, eyes (source 787-826) ---- */
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 60);
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.45, 0.35, 0.45);
composer.addPass(bloom);
composer.addPass(new OutputPass());

const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: U, vertexShader: bgVS, fragmentShader: bgFS, depthTest: false, depthWrite: false }));
bg.frustumCulled = false; bg.renderOrder = -1000; scene.add(bg);
const dust = new THREE.Points(dustGeometry(), new THREE.ShaderMaterial({ uniforms: U, vertexShader: dustVS, fragmentShader: dustFS, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
dust.renderOrder = 5; scene.add(dust);

const shark = new THREE.Group(); scene.add(shark);
const add = o => ({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, ...o });
const shellMat = new THREE.ShaderMaterial(add({ uniforms: { ...U, uCoreScale: { value: 1 } }, vertexShader: shellVS, fragmentShader: shellFS, side: THREE.DoubleSide }));
const coreMat = new THREE.ShaderMaterial(add({ uniforms: { ...U, uCoreScale: { value: 0.62 } }, defines: { CORE: 1 }, vertexShader: shellVS, fragmentShader: coreFS, side: THREE.FrontSide }));
const innerMat = new THREE.ShaderMaterial(add({ uniforms: { ...U, uMul: { value: 1 }, uPulse: { value: 1 }, uWhite: { value: 0 } }, vertexShader: lineVS, fragmentShader: lineFS }));
const creaseMat = new THREE.ShaderMaterial(add({ uniforms: { ...U, uMul: { value: 1 }, uPulse: { value: 0.35 }, uWhite: { value: 0 } }, vertexShader: lineVS, fragmentShader: lineFS }));
const teethMat = new THREE.ShaderMaterial(add({ uniforms: { ...U, uMul: { value: 1 }, uPulse: { value: 0.2 }, uWhite: { value: 0.6 } }, vertexShader: lineVS, fragmentShader: lineFS }));
const sparkMat = new THREE.ShaderMaterial(add({ uniforms: U, vertexShader: sparkVS, fragmentShader: sparkFS }));
const streamMat = new THREE.ShaderMaterial(add({ uniforms: U, vertexShader: streamVS, fragmentShader: streamFS }));
const eyeMat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: eyeVS, fragmentShader: eyeFS });
const stream = new THREE.Points(coreStreamGeometry(), streamMat); stream.renderOrder = 1;
shark.add(stream);

function eyeGeometry(side) {
  const r = SH.eye.r * LB * S.eye;
  const g = new THREE.SphereGeometry(r, 28, 18);
  const th = side > 0 ? SH.eye.th : Math.PI - SH.eye.th;
  const p = surf(SH.eye.s, th), p2 = surf(SH.eye.s, th + 0.01 * side), p3 = surf(SH.eye.s + 0.004, th);
  const zA = new THREE.Vector3().crossVectors(p3.clone().sub(p), p2.clone().sub(p)).normalize();
  if (zA.z * side < 0) zA.negate();
  const xA = p.clone().sub(p3).normalize(); xA.addScaledVector(zA, -xA.dot(zA)).normalize();
  const yA = new THREE.Vector3().crossVectors(zA, xA);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(xA, yA, zA).scale(V(1.0, 1.05, 0.5)).setPosition(p.clone().addScaledVector(zA, -r * 0.05)));
  g.setAttribute('aSide', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(side), 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 6);
  return g;
}

/* ---- approved, adapted: build from the shape (source 828-849); each fin is its own mesh, so BufferGeometryUtils is not needed ---- */
let parts = [], layers = null, sparks = null, built = '';
function buildShark() {
  for (const m of parts) { shark.remove(m); m.geometry.dispose(); }
  const bodyG = bodyGeometry();
  const fins = finSet(S.pectoral);
  for (const f of fins) f.g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 6);
  const [innerG, creaseG, teethG] = lineSets(fins);
  const mk = (g, m, o) => { const x = new THREE.Mesh(g, m); x.renderOrder = o; return x; };
  const lines = (g, m, o) => { const x = new THREE.LineSegments(g, m); x.renderOrder = o; return x; };
  sparks = new THREE.Points(sparkleGeometry(fins), sparkMat); sparks.renderOrder = 3;
  layers = {
    glow: [mk(bodyG, coreMat, 1), stream],
    shark: [mk(bodyG, shellMat, 3), ...fins.map(f => mk(f.g, shellMat, 3)), lines(innerG, innerMat, 1), lines(creaseG, creaseMat, 3), lines(teethG, teethMat, 3),
      ...[1, -1].map(side => new THREE.Mesh(eyeGeometry(side), eyeMat))],
    stars: [sparks],
  };
  parts = [layers.glow[0], ...layers.shark, sparks];
  shark.add(...parts);
  for (let i = 0; i <= 32; i++) { const p = prof(i / 32); U.uProfH.value[i] = (p.top + p.bot) * 0.5 * LB; U.uProfW.value[i] = p.w * LB; }
  U.uHinge.value.copy(hingeFor());
  built = S.pectoral + '|' + S.eye;
  applySparkCount(); applyShow();
}
function ensureShark() { if (built !== S.pectoral + '|' + S.eye) buildShark(); }
function applySparkCount() { if (sparks) sparks.geometry.setDrawRange(0, Math.round(SPARK_MAX * S.sparkles)); }
function applyShow() { for (const k of Object.keys(layers)) for (const o of layers[k]) o.visible = show[k]; bloom.enabled = show.glow; }
buildShark();

/* ---- approved, adapted: camera, drag, zoom, reset (source 852-878) ---- */
const quality = 1;
const cam = { yaw: 0, pitch: 0.10, zoom: 1, baseDist: 9 };
let drawn = false, drawFailed = false;
function resize() {
  const w = Math.max(1, d.host.clientWidth | 0), h = Math.max(1, d.host.clientHeight | 0);
  const pr = Math.min(window.devicePixelRatio || 1, quality);
  renderer.setPixelRatio(pr); renderer.setSize(w, h, false);
  composer.setPixelRatio(pr); composer.setSize(w, h);
  camera.aspect = w / h;
  // glue: a wide, short stage would leave the shark small (the approved page was 1230 x 992). fit is
  // exactly 1 at that shape; it grows to at most 1.7, with the shark at most about half the width.
  const fit = Math.max(1, Math.min(1.7, 0.52 * camera.aspect));
  camera.zoom = fit; camera.updateProjectionMatrix();
  U.uPR.value = pr * h * fit / 800;
  const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  cam.baseDist = Math.max(7.2, 2.9 / (half * camera.aspect));
  // setSize clears the canvas, so draw again. This runs outside the clock's own try, so a draw that
  // throws here is reported the same way, never left as a blank stage; after a draw that failed (here
  // or in the clock, which reports its own) there is no redraw, so one failure is reported once.
  if (drawn && !drawFailed) {
    try { placeCamera(); composer.render(0); } catch (e) {
      drawFailed = true;
      if (typeof d.onError !== 'function') throw e;
      console.error('shark-renderer: draw-failed in resize:', e);   // the app shows only the kind
      d.onError('draw-failed');
    }
  }
}
const camTarget = new THREE.Vector3();
function placeCamera() {
  const dist = cam.baseDist * cam.zoom;
  const pitch = cam.pitch - 0.14 * PRESENCE;
  camera.position.set(Math.sin(cam.yaw) * Math.cos(pitch) * dist, Math.sin(pitch) * dist + 0.15, Math.cos(cam.yaw) * Math.cos(pitch) * dist).add(camTarget);
  camera.lookAt(camTarget);
}
const viewMoved = () => { if (typeof d.onView === 'function') d.onView(); };
let drag = null;
canvas.addEventListener('pointerdown', e => { if (e.button !== 0) return; drag = { x: e.clientX, y: e.clientY, yaw: cam.yaw, pitch: cam.pitch }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', e => { if (!drag) return; cam.yaw = drag.yaw - (e.clientX - drag.x) * 0.006; cam.pitch = Math.max(-0.6, Math.min(1.1, drag.pitch + (e.clientY - drag.y) * 0.005)); viewMoved(); });
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(ev, () => { drag = null; });
canvas.addEventListener('wheel', e => { e.preventDefault(); cam.zoom = Math.max(0.35, Math.min(1.8, cam.zoom * (1 + e.deltaY * 0.001))); viewMoved(); }, { passive: false });
canvas.addEventListener('dblclick', () => { cam.yaw = 0; cam.pitch = 0.10; cam.zoom = 1; viewMoved(); });

/* ---- glue: a click on the shark's body opens "What Mako knows" (S82) ---- */
// shark-shape.js's createSharkTap tells a click from a drag, a double-click and a click on empty
// water; this asks Three.js's raycaster whether a point is on the shark's own meshes (body and
// fins, at the current swim pose; the vertex shader's tail sway is not in it, so the edge is
// approximate by a few pixels). The pointer shows a hand over the shark. Drawing is unchanged.
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function onShark(x, y) {
  if (!layers || !show.shark) return false;
  const r = canvas.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return false;
  ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  shark.updateMatrixWorld(true);
  ray.setFromCamera(ndc, camera);
  return ray.intersectObjects(layers.shark.filter(o => o.isMesh), false).length > 0;
}
let tap = null;
if (typeof d.onSharkClick === 'function') {
  // glue: asked for a click but shark-shape.js has no tap: refused visibly, never a dead shark.
  if (!window.ccSharkShape || typeof window.ccSharkShape.createSharkTap !== 'function') throw refusal('tap-missing');
  tap = window.ccSharkShape.createSharkTap({
    hit: onShark, onTap: (e) => d.onSharkClick(e), log: typeof d.log === 'function' ? d.log : undefined,
    setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (id) => clearTimeout(id), now: () => performance.now(),
  });
  canvas.addEventListener('pointerdown', e => tap.down(e));
  canvas.addEventListener('pointerup', e => tap.up(e));
  canvas.addEventListener('click', e => tap.click(e));
  canvas.addEventListener('pointercancel', () => tap.cancelPress());
  canvas.addEventListener('dblclick', () => tap.dblclick());
  canvas.addEventListener('pointermove', e => { tap.move(e); if (!drag) canvas.classList.toggle('mk-shark-over', tap.over(e.clientX, e.clientY)); });
  canvas.addEventListener('pointerleave', () => canvas.classList.remove('mk-shark-over'));
}

/* ---- approved: swim path (source 881-892) ---- */
function pathPos(mode, t) {
  if (mode === 'loop') { const u = t * 0.10; return V(2.0 * Math.sin(u), 0.18 * Math.sin(2 * u + 0.6), 1.7 * Math.cos(u) - 0.6); }
  if (mode === 'eight') { const u = t * 0.085; return V(2.2 * Math.sin(u), 0.22 * Math.sin(3 * u), 1.3 * Math.sin(2 * u) - 0.4); }
  return V(0.30 * Math.sin(t * 0.11), 0.14 * Math.sin(t * 0.17 + 1), 0.45 * Math.sin(t * 0.07));
}
function pathPose(mode, t) {
  const p = pathPos(mode, t);
  if (mode === 'cruise') return { p, yaw: -0.18 + 0.30 * Math.sin(t * 0.09 + 0.5) + 0.10 * Math.sin(t * 0.23), pitch: 0.05 * Math.sin(t * 0.13) };
  const q = pathPos(mode, t + 0.05).sub(p);
  return { p, yaw: Math.atan2(-q.z, q.x), pitch: Math.asin(Math.max(-1, Math.min(1, q.y / Math.max(q.length(), 1e-6)))) };
}
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

/* ---- approved, adapted: state and per-frame update (source 897-962) ---- */
let state = 'idle', reduced = false;
const mix = { listen: 0, think: 0, speak: 0 };
let voice = 0, voiceTarget = 0;
let pathT = 0, phase = 0, prevYaw = null, turnS = 0, roll = 0;
const dustOff = new THREE.Vector3();

function update(dt) {
  const still = reduced;
  const motion = still ? 0 : 1;
  const k = still ? 1 : Math.min(1, dt * 3);   // glue: one still frame per state must show the state at once
  mix.listen += ((state === 'listening' ? 1 : 0) - mix.listen) * k;
  mix.think += ((state === 'thinking' ? 1 : 0) - mix.think) * k;
  mix.speak += ((state === 'speaking' ? 1 : 0) - mix.speak) * k;
  voice += (voiceTarget - voice) * Math.min(1, dt * 14);
  const v = reduced ? 0.5 * mix.speak : voice;
  const sc = PRESENCE;

  const spd = S.speed * (1 - 0.2 * mix.listen);
  pathT += dt * spd * motion * (1 - 0.3 * sc);
  phase += dt * Math.PI * 2 * 0.55 * spd * (1 - 0.38 * sc) * motion;   // bigger means a slower, heavier tail beat
  U.uTime.value += dt * (reduced ? 0.0 : 1);
  U.uFlowT.value += dt * S.flow * 0.035 * (1 + 1.5 * mix.think) * (reduced ? 0.15 : 1);
  U.uPhase.value = still ? 1.2 : phase;
  U.uAmp.value = S.tail * (reduced ? 0.35 : 1) * (1 - 0.12 * sc);
  U.uGape.value = 0.008 + 0.06 * sc;                              // the jaw only parts; never a gaping hole

  const pose = pathPose(S.path, pathT);
  if (prevYaw === null) prevYaw = pose.yaw;
  const yawRate = dt > 0 ? wrap(pose.yaw - prevYaw) / Math.max(dt * spd, 1e-3) : 0; prevYaw = pose.yaw;
  turnS += (Math.max(-1, Math.min(1, yawRate * 2.2)) - turnS) * Math.min(1, dt * 2);
  roll += (-turnS * 0.25 - roll) * Math.min(1, dt * 2);
  U.uTurn.value = still ? 0 : -turnS * 0.18;
  shark.position.copy(still ? V(0, 0, 0) : pose.p.multiplyScalar(1 - 0.35 * sc));
  const yaw = reduced ? -0.35 : pose.yaw;
  shark.rotation.set(still ? 0 : roll, yaw, still ? 0 : pose.pitch, 'YZX');
  shark.scale.setScalar(1 + 0.22 * sc);

  if (S.path === 'cruise' && !still) dustOff.addScaledVector(V(Math.cos(pose.yaw), 0, -Math.sin(pose.yaw)), -dt * 0.30 * spd * (1 - 0.3 * sc));
  U.uDust.value.copy(dustOff);
  U.uDustA.value = 1 + 0.6 * sc;
  U.uWater.value = S.water;

  U.uDef.value = 0.15 + 0.85 * sc;
  U.uFinEdge.value = 0.55 * (1 + 0.8 * sc);
  U.uBright.value = 0.88 + 0.12 * Math.max(mix.listen, mix.think, mix.speak) + 0.35 * mix.speak * v;
  U.uRim.value = S.rim * (1 + 0.25 * mix.listen);
  U.uFill.value = S.fill; U.uGrain.value = S.grain * (1 - 0.4 * sc);
  innerMat.uniforms.uMul.value = S.filaments * (1 + 0.25 * mix.think) * (1 - 0.3 * sc);
  creaseMat.uniforms.uMul.value = (0.5 + 0.5 * S.filaments) * (0.45 + 1.3 * sc);
  teethMat.uniforms.uMul.value = 0.25 + 1.6 * sc;
  U.uCore.value = S.core * (1 + 0.35 * mix.think);
  U.uSparkA.value = 1 - 0.3 * sc;
  U.uThink.value = mix.think * (reduced ? 0 : 1);
  U.uListen.value = mix.listen; U.uSpeak.value = mix.speak; U.uVoice.value = v;
  U.uTwinkle.value = reduced ? 0.5 : 1;
  bloom.strength = S.bloom * 0.45 * (1 + 0.35 * mix.speak * v + 0.1 * mix.listen) * (1 - 0.3 * S.water);
  bloom.threshold = 0.45 + 0.15 * S.water;
}

/* ---- approved: colours (source 985) ---- */
function applyColours() { U.uShell.value.set(S.shell); U.uEdge.value.set(S.edge); U.uHot.value.set(S.hot); U.uDeep.value.set(S.deep); U.uMist.value.set(S.mist); U.uNebula.value = S.nebula; }

/* ---- glue: the module's calls ---- */
// One frame from shark-shape.js's clock: { state, dt (ms), voice (0..1), motion }.
function draw(frame) {
  const f = frame || {};
  state = STATES.includes(f.state) ? f.state : 'idle';
  reduced = !f.motion;
  voiceTarget = state === 'speaking' ? Math.max(0, Math.min(1, f.voice || 0)) : 0;
  const dt = Math.min((f.dt || 0) / 1000, 0.1);
  try { update(dt); placeCamera(); composer.render(dt); } catch (e) { drawFailed = true; throw e; }
  drawn = true;
}
// next: a look id ('dusk'), or any of KEYS, plus show: { shark, glow, stars }. Unknown keys are ignored.
// A value of the wrong kind or out of range refuses the whole call: nothing changes, it returns
// false, and the reason goes to Logs.
function setLook(next) {
  const n = typeof next === 'string' ? { look: next } : (next ?? {});
  const problem = lookProblem(n);
  if (problem) { if (typeof d.log === 'function') d.log(`[shark] REFUSED: the look was not changed: ${problem}\n`); return false; }
  if (n.look !== undefined) { for (const k of LOOK_KEYS) S[k] = LOOKS[n.look][k]; S.name = LOOKS[n.look].name; }
  for (const k of KEYS) if (k !== 'shape' && n[k] !== undefined) S[k] = n[k];
  if (n.show) for (const k of Object.keys(show)) if (n.show[k] !== undefined) show[k] = n.show[k];
  applyColours(); ensureShark(); applySparkCount(); applyShow(); viewMoved();
  return true;
}
// glue: a copy of the current settings and show switches (read-only; for tests and a later
// settings screen).
function settings() { return { ...S, show: { ...show } }; }
function dispose() {
  scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  bloom.dispose(); composer.dispose(); renderer.dispose(); canvas.remove();
}
applyColours();
if (d.look) setLook(d.look);
resize();
return { draw, resize, setLook, settings, dispose, canvas, hitShark: onShark };
}

for (const v of Object.values(LOOKS)) Object.freeze(v);   // glue: the published presets can't be changed
window.ccSharkRenderer = Object.freeze({ create, STATES: Object.freeze(STATES.slice()), LOOKS: Object.freeze(LOOKS) });
window.dispatchEvent(new Event('mako-shark-renderer-ready'));
