// Turns the list of real names into stars: projects (brightest), agents and folders (smaller), files (specks).
import { SHAPE } from './shark-shape-B3.js';
export const SLOTS = [ // fixed places on and around the shark, so a project never moves
  { key: 'head', title: 'Head', at: [0.98, 0.16, 0.2], out: [0.95, 0.22, 0.2], up: true },
  { key: 'top', title: 'Top fin', at: [-0.20, 0.60, 0.02], out: [-0.1, 0.9, 0] },
  { key: 'heart', title: 'Heart', at: [-0.62, -0.02, 0.3], out: [-0.7, -0.35, 0.3] },
  { key: 'fin', title: 'Side fin', at: [0.12, -0.62, 0.5], out: [0.25, -0.8, 0.2] },
  { key: 'tail', title: 'Tail', at: [-2.08, 0.42, 0.02], out: [-0.8, 0.3, 0] },
  { key: 'low', title: 'Low tail', at: [-1.9, -1.15, 0.2], out: [-0.4, -0.6, 0.1] },
  { key: 'sky', title: 'Upper left', at: [-1.75, 1.45, -0.2], out: [-0.5, 0.6, 0] },
  { key: 'deep', title: 'Lower right', at: [2.35, -1.2, -0.1], out: [0.5, -0.5, 0] },
];
// The shark is drawn 3.2 times its own size here. From outside, every star sits in its body (its "home");
// as you fly in, the stars spread out to their places in the open nebula.
const BIG = 3.2, LEN = 3.2 * 1.11 * BIG, HOMES = { head: [0.98, 0.09], top: [-0.20, 0.56], heart: [-0.55, 0.0], fin: [0.12, -0.60], tail: [-2.06, 0.42], low: [-1.98, -0.36], sky: [0.35, 0.13], deep: [0.50, -0.13] };
export function bodyAt(x) { const s = 0.5 - x / LEN, b = SHAPE.shape.body; let i = 1; while (i < b.s.length - 1 && b.s[i] < s) i++; const t = Math.max(0, Math.min(1, (s - b.s[i - 1]) / (b.s[i] - b.s[i - 1]))), at = (a) => (a[i - 1] + (a[i] - a[i - 1]) * t) * LEN; return s < 0 || s > 1 ? [0, 0] : [at(b.top), at(b.bot)]; }
export const inBody = (x, y) => { const [up, down] = bodyAt(x); return y > 0 ? y * up : y * down; }; // y from -1 (belly) to 1 (back)
const homeOf = (slot, p) => { const h = HOMES[slot.key].map((v) => v * BIG), dx = p[0] - slot.at[0], dy = p[1] - slot.at[1]; if (['head', 'heart', 'sky', 'deep'].includes(slot.key)) { const x = Math.max(-4.4, Math.min(4.6, h[0] + dx * 0.95)); return [x, inBody(x, Math.max(-0.72, Math.min(0.72, dy * 0.75))), 0.5]; } return [h[0] + dx * 0.3, h[1] + dy * 0.3, 0.2]; };
export const TINTS = { head: '#8fb8ff', top: '#c39bff', heart: '#ff9fc4', fin: '#7fe6ff', tail: '#b9a2ff', low: '#8fd0ff', sky: '#ff9fdc', deep: '#a9b8ff' };
export const NAMES = Object.create(null); // the name you gave each folder (one may be called "constructor", so no built-in names): read from settings on your PC (app/brain-map.js)
export const FIRST = {}; // a new map starts empty; the + adds your projects
export function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); h ^= h >>> 15; h = Math.imul(h, 2246822507); return (h ^ (h >>> 13)) >>> 0; }
export const rand = (seed) => { let v = (typeof seed === 'string' ? hash(seed) : seed) >>> 0; return () => { v = (v + 0x6d2b79f5) >>> 0; let t = Math.imul(v ^ (v >>> 15), v | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const AGENT = /^(\.claude\/agents|agent-roles)\/([^/]+)\.md$/, SKIP = /readme|skeleton|template/i;
const len = (a) => Math.hypot(...a), sub = (a, b) => a.map((v, i) => v - b[i]);

export function buildStars(data, slots, places) {
  const stars = [], byId = new Map(), push = (s) => { s.i = stars.length; stars.push(s); byId.set(s.id, s); return s; };
  for (const slot of SLOTS) {
    const use = slots[slot.key]; if (!use) continue;
    const r = use.root ? data.roots.findIndex((x) => x.id === use.root) : -1, error = use.root ? (r < 0 ? 'its folder is not in the settings any more' : data.roots[r].error ?? 'its files are not read yet') : '', empty = !error && (r < 0 || !data.files.some((f) => f[0] === r)), name = use.name || NAMES[use.root] || use.root;
    const main = push({ id: `slot:${slot.key}`, kind: 'project', name, slot: slot.key, p: slot.at, tint: empty ? '#ffffff' : TINTS[slot.key], empty, error, note: r < 0 ? '' : data.roots[r].note || '', root: use.root, files: [], kids: [], path: '' });
    if (empty || error) continue;
    const files = data.files.map((f, i) => ({ f, i })).filter((x) => x.f[0] === r), dirs = new Map(), agents = [];
    for (const { f } of files) {
      const a = f[1].match(AGENT); if (a && !SKIP.test(a[2])) agents.push([a[2], f]);
      const seg = f[1].split('/'); for (let d = 1; d <= Math.min(2, seg.length - 1); d++) { const k = seg.slice(0, d).join('/'); dirs.set(k, (dirs.get(k) || 0) + 1); }
    }
    const minor = [];
    for (const [k, n] of dirs) { if (/^(\.claude|agent-roles)(\/agents)?$/.test(k) && agents.length) continue; const deep = k.includes('/'); if (deep && n < 9) continue; minor.push({ id: `${use.root}/${k}`, kind: 'folder', name: k.split('/').pop(), path: k, count: n, deep }); }
    for (const [n, f] of agents) minor.push({ id: `${use.root}/${f[1]}`, kind: 'agent', name: n, path: f[1], when: f[2], count: 1 });
    minor.sort((a, b) => (a.deep || 0) - (b.deep || 0) || (b.count - a.count) || (a.id < b.id ? -1 : 1));
    // Every small star keeps a saved place. A new one takes the freest of 90 spots its own name gives it.
    const taken = minor.filter((m) => places[m.id]).map((m) => places[m.id]), o = slot.out, ol = len(o) || 1;
    for (const m of minor) {
      let at = places[m.id];
      if (!at) {
        const parent = m.deep && byId.get(`${use.root}/${m.path.split('/')[0]}`), c = parent ? parent.p : slot.at, rnd = rand(m.id); let best = -1;
        for (let k = 0; k < 90; k++) {
          const u = rnd() * 2 - 1, t = rnd() * 6.2832, q = Math.sqrt(1 - u * u), rr = parent ? 0.16 + rnd() * 0.2 : m.kind === 'agent' ? 0.36 + rnd() * 0.62 : 0.42 + rnd() * 0.72;
          const d = [q * Math.cos(t), u * 0.9, q * Math.sin(t) * 0.55], lean = parent ? 0.05 : 0.22 + rnd() * 0.16, s = c.map((v, i) => v + d[i] * rr + (o[i] / ol) * lean);
          if (Math.abs(s[1]) > 2.1 || (!parent && (Math.abs(s[0]) < 1.9 && s[1] > -0.45 && s[1] < 0.36))) continue; // off the shark's body
          const dx = Math.abs(s[0] - slot.at[0]), dy = (s[1] - slot.at[1]) * (slot.up ? 1 : -1); if (dx < 0.56 && dy > 0 && dy < 0.5) continue; // room for the project's name
          let near = 9; for (const x of taken) near = Math.min(near, Math.hypot(x[0] - s[0], x[1] - s[1])); near = Math.min(near, len(sub(s, slot.at)) * 1.1); if (near > best) { best = near; at = s; }
        }
        at = (at || [c[0] + o[0], c[1] + o[1], c[2]]).map((v) => +v.toFixed(4)); places[m.id] = at; taken.push(at);
      }
      main.kids.push(push({ ...m, p: at, slot: slot.key, tint: main.tint, root: use.root, parent: main, files: [] }));
    }
    for (const { f } of files) {
      const id = `${use.root}/${f[1]}`; if (byId.has(id)) continue; // an agent's file is its star
      const seg = f[1].split('/'); let home = main; for (let d = Math.min(2, seg.length - 1); d > 0; d--) { const h = byId.get(`${use.root}/${seg.slice(0, d).join('/')}`); if (h) { home = h; break; } }
      const rnd = rand(id), u = rnd() * 2 - 1, t = rnd() * 6.2832, q = Math.sqrt(1 - u * u), rr = (home === main ? 0.12 : 0.045) + (home.deep ? 0.10 : 0.17) * Math.pow(rnd(), 0.6);
      const s = push({ id, kind: 'file', name: seg.at(-1), path: f[1], when: f[2], p: [home.p[0] + q * Math.cos(t) * rr, home.p[1] + u * rr, home.p[2] + q * Math.sin(t) * rr * 0.6], slot: slot.key, tint: main.tint, root: use.root, parent: home });
      home.files.push(s); if (home !== main) main.files.push(s);
    }
  }
  for (const s of stars) { const slot = SLOTS.find((x) => x.key === s.slot); s.home = s.kind === 'project' ? [...HOMES[s.slot].map((v) => v * BIG), 0.5] : s.kind === 'file' ? s.parent.home : homeOf(slot, s.p); }
  return { stars, byId };
}
