// Mako's brain map: one nebula, your projects as its brightest stars, the approved shark on top.
import * as THREE from '../vendor/three/three.module.min.js';
import { create as createShark } from './shark.js'; import { SHAPE } from './shark-shape-B3.js'; import { openPage } from './page.js';
import { makeNebula } from './nebula.js'; import { makeCloud, makeStars } from './brain.js';
import { buildStars, SLOTS, FIRST, NAMES } from './data.js';
// mountBrainMap draws the map inside `host` (a positioned box). api: { data, save, file, addFolder, relink }, Mako's guarded
// calls (app/brain-map.js). tasks: [[name, state word, colour, star id]]. page.js gives the map a page of its own there.
export async function mountBrainMap({ host, api, tasks = [], look = '' }) {
const page = await openPage(host), addEventListener = page.listen, cx = (e) => e.clientX - page.box().left, cy = (e) => e.clientY - page.box().top; let { width: innerWidth, height: innerHeight } = page.size();
const $ = (id) => page.root.getElementById(id), quiet = matchMedia('(prefers-reduced-motion: reduce)').matches, args = new URLSearchParams(look ? { look } : {});
const el = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k); return e; }, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), ease = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const pref = { get: (k) => { try { return localStorage.getItem('brain.' + k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem('brain.' + k, v); } catch { /* private window: not remembered */ } } };
let toastT; const HINT = 'No projects yet. Press + to add one.'; // it stays until there is a project (S98, #848)
const hint = () => { const t = $('toast'); if (stars.some((s) => s.kind === 'project')) { if (t.textContent === HINT) t.hidden = true; return; } if (!t.hidden && t.textContent !== HINT) return; clearTimeout(toastT); t.textContent = HINT; t.hidden = false; };
const toast = (m, undo) => { $('toast').textContent = m; if (undo) $('toast').append(el('button', { textContent: 'Undo', onclick: undo })); $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; hint(); }, undo ? 9000 : 5000); };
const fail = (m) => { $('stop').textContent = m; $('stop').hidden = false; };

let data; try { data = await api.data(); if (data?.ok !== true) throw new Error(data?.error || 'Mako did not answer'); } catch (e) { fail('The map could not read its projects: ' + e.message); throw e; }
if (page.closed()) throw new Error('the map was closed while it was opening');
Object.assign(NAMES, data.state?.names);
let slots = data.state?.slots ?? structuredClone(FIRST), places = data.state?.places ?? {}, stars, byId, drawn, saveT;
const lastAt = Object.assign(Object.create(null), data.state?.last); // the place each folder last held, so its saved stars move with it when it comes back elsewhere (S98, #848); no built-in names in it: a folder may be called "constructor"
const remember = () => { for (const [k, u] of Object.entries(slots)) if (u?.root) lastAt[u.root] = k; };
const saveNow = async () => { clearTimeout(saveT); saveT = 0; remember(); try { const r = await api.save({ slots, places, names: { ...NAMES }, last: { ...lastAt } }); if (r?.ok !== true) throw new Error(r?.error || 'Mako did not answer'); return true; } catch (e) { toast('Could not save this change (' + e.message + '). It will be gone after a restart.'); return false; } };
const save = () => { clearTimeout(saveT); saveT = setTimeout(saveNow, 250); };
// main reads only the projects on the map, so a change to them is saved first and then read again
const reread = async () => { if (!(await saveNow())) return false; try { const next = await api.data(); if (next?.ok !== true) throw new Error(next?.error || 'Mako did not answer'); data = next; return true; } catch (e) { toast('Could not read the projects again: ' + e.message); return false; } };

// ---- the picture
let engine; try { engine = createShark({ host: $('sky'), shape: SHAPE.shape, look: 'dusk', before, onError: (k) => { if (k !== 'webgl-context-lost') stopped('The picture stopped (' + k + '). Close the map and open it again.'); } }); } catch (e) { fail('This window cannot draw the map (' + (e.kind || e.message) + ').'); throw e; }
const { scene, camera, canvas } = engine;
const neb = makeNebula(new URL('./nebula.jpg', import.meta.url).href, (e) => { wake(); if (e instanceof Error) fail('The nebula picture did not load.'); page.body.dataset.ready = Math.round(performance.now()); }), cloud = makeCloud(); scene.add(neb.mesh, cloud.group);
function rebuild() { if (drawn) { scene.remove(drawn.group); drawn.dispose(); } const known = Object.keys(places).length; ({ stars, byId } = buildStars(data, slots, places)); drawn = makeStars(stars); scene.add(drawn.group); if (Object.keys(places).length !== known) save(); relight(); }

// ---- where we are: whole brain, one project, or one folder
let dirty = true, broken = false; // the pace below: something changed since the last frame; the picture stopped for good (S98, #848)
let focus = null, hover = null, chosen = null, sharkOn = pref.get('shark') !== 'off', namesOn = pref.get('names') !== 'off', tasksOn = false;
const HALF = Math.tan(THREE.MathUtils.degToRad(17)), homeDist = () => Math.max(7.7, 4.0 / (HALF * (innerWidth / innerHeight)));
const outDist = () => Math.max(16.8, 9.13 / (HALF * (innerWidth / innerHeight))), cam = { t: new THREE.Vector3(), yaw: 0, pitch: 0.06, d: 30 }, goal = { t: new THREE.Vector3(), yaw: 0, pitch: 0.06, d: 0 }; goal.d = sharkOn ? outDist() : homeDist(); if (quiet) cam.d = goal.d;
const project = (s) => (s.kind === 'project' ? s : s.parent.kind === 'project' ? s.parent : s.parent.parent);
let outside = sharkOn; // true while you look at the whole shark
function go(s) {
  outside = s === 'shark' && sharkOn; if (s === 'shark') s = null;
  focus = s; chosen = null; hover = null;
  if (!s) { goal.t.set(0, 0, 0); goal.d = outside ? outDist() : homeDist(); goal.yaw = 0; goal.pitch = 0.06; }
  else { const mine = s.kind === 'project' ? s.kids : stars.filter((x) => x.parent === s || (x.root === s.root && x.path.startsWith(s.path + '/') && x.kind !== 'file')); const c = new THREE.Vector3(...s.p); let r = s.kind === 'project' ? 0.7 : 0.24, wide = 0; const list = innerWidth > 900 ? 392 : 0; // the side list covers this much
    if (mine.length && s.kind === 'project') { const b = new THREE.Box3().setFromPoints([...mine.map((x) => new THREE.Vector3(...x.p)), c]); b.getCenter(c); const z = b.getSize(new THREE.Vector3()); r = Math.max(0.55, z.length() * 0.42); wide = z.x / 2 * 1.25 / ((innerWidth - list) / innerHeight); }
    goal.d = Math.max(0.85, r / HALF * 1.02, wide / HALF); const side = list / innerHeight * goal.d * HALF; goal.t.copy(c); goal.t.x += side; goal.yaw = 0; goal.pitch = 0.03; }
  if (quiet) { cam.t.copy(goal.t); Object.assign(cam, { d: goal.d, yaw: goal.yaw, pitch: goal.pitch }); }
  relight(); showList(); trail();
}
function relight() {
  wake(); if (!drawn) return; const P = focus && project(focus), F = focus?.kind === 'folder' ? focus : null;
  drawn.light((s) => { const inP = P && s.slot === P.slot; let v;
    if (outside) v = s.kind === 'project' ? 1 : s.kind === 'file' ? 0 : s.deep ? 0.3 : 0.6;
    else if (!focus) v = s.kind === 'file' ? 0 : s.deep ? 0.6 : 1;
    else if (!inP) v = s.kind === 'project' ? 0.4 : s.kind === 'file' ? 0 : 0.12;
    else if (!F) v = s.kind === 'file' ? 0.6 : 1.15;
    else v = s === F ? 1.2 : s.parent === F ? 1.3 : s.root === F.root && s.path.startsWith(F.path + '/') ? 1 : s.kind === 'file' ? 0.12 : s.kind === 'agent' ? 0 : 0.4;
    if (s === hover || s === chosen) v = Math.max(1.5, v); return v; });
}
let clock = 0, sharkA = sharkOn ? 1 : 0; const sway = { t: 0 }, v3 = new THREE.Vector3();
let go01 = 0, dressed = null, pr0 = 0;
const basePR = () => engine.renderer.getPixelRatio() * innerHeight / 800;
// the nebula shows through the shark's own body and fins: the same picture, seen as through a window
function dress({ shark, layers, shellVS, shellMat, U }) {
  if (dressed === layers) return; dressed = layers; const skins = layers.shark.filter((o) => o.material === shellMat);
  skins.forEach((o, i) => { const w = new THREE.Mesh(o.geometry, neb.skin(U, shellVS, i > 0)); w.renderOrder = 0; w.frustumCulled = false; shark.add(w); });
}
function before(dt, ctx) { const { U, shark, bloom, layers } = ctx;
  clock += dt; if (!hover && !quiet) sway.t += dt; const k = 1 - Math.exp(-dt * 3.2); cam.t.lerp(goal.t, k); for (const a of ['yaw', 'pitch']) cam[a] += (goal[a] - cam[a]) * k; cam.d *= Math.pow(goal.d / cam.d, k);
  const hd = homeDist(), gone = 1 - ease(Math.log(hd * 1.08), Math.log(Math.max(hd * 1.5, outDist() * 0.97)), Math.log(cam.d)), far = ease(hd * 0.42, hd * 0.8, cam.d), amt = quiet ? 0 : 0.25 + 0.75 * far + 0.9 * (1 - gone), yaw = cam.yaw + amt * (0.12 * Math.sin(sway.t * 0.11) + 0.03 * Math.sin(sway.t * 0.23)), pitch = cam.pitch + amt * 0.035 * Math.sin(sway.t * 0.13);
  camera.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(cam.d).add(cam.t); camera.lookAt(cam.t); camera.near = Math.min(0.1, cam.d * 0.1); camera.zoom = 1; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  // a calm overlay, so the projects stay the brightest; the shark swims in place, so every star keeps its place on it; it fades as you fly in
  go01 = gone; dress(ctx); shark.position.set(0, 0, 0); shark.rotation.set(0, 0, 0); shark.scale.multiplyScalar(3.2); ctx.dust.scale.setScalar(3.2); ctx.dust.visible = ctx.bg.visible = gone < 0.999; U.uPR.value = basePR(U) * 3.2; sharkA += ((sharkOn ? 1 : 0) - sharkA) * (quiet ? 1 : Math.min(1, dt * 4)); const a = sharkA * (1 - ease(0.35, 0.95, gone)); U.uBright.value *= a; U.uFill.value *= 0.3; U.uCore.value *= 0.16; U.uSparkA.value *= 0.12; shark.visible = a > 0.012; for (const e of layers.shark.slice(-2)) e.visible = a > 0.5;
  bloom.threshold += (0.62 - bloom.threshold) * gone; bloom.strength += (0.36 - bloom.strength) * gone; bloom.radius = 0.35 + 0.15 * gone;
  const px = engine.renderer.getPixelRatio() * innerHeight / 1080, asp = innerWidth / innerHeight; cloud.U.uT.value = quiet ? 0 : clock; cloud.U.uPR.value = px; cloud.U.uGo.value = drawn.U.uGo.value = gone; cloud.U.uA.value = (0.55 + 0.45 * far) * (0.55 + 0.45 * gone); drawn.U.uT.value = quiet ? 0 : clock; drawn.U.uPR.value = px; drawn.U.uNear.value = 1 - far;
  const N = neb.U; N.uT.value = quiet ? 0 : clock; N.uAsp.value = asp; N.uZoom.value = (1 + 0.75 * (1 - ease(0.6, hd, cam.d))) * (0.60 + 0.40 * gone); N.uOpen.value = gone; engine.renderer.getDrawingBufferSize(N.uRes.value); N.uSkin.value = a > 0.5 ? 1 : a * 2; N.uLook.value.set(yaw + cam.t.x * 0.09, pitch * 0.8 + cam.t.y * 0.09); N.uGain.value = 0.62 - 0.14 * (1 - far) + 0.34 * (1 - gone);
  v3.set(0, 0, 0).project(camera); N.uC.value.set(v3.x, v3.y, 5.7 / (cam.d * HALF * asp), 1.25 / (cam.d * HALF));
}

// ---- names, laid over the picture; overlapping ones wait their turn
const tags = new Map(), at = new THREE.Vector3(), at2 = new THREE.Vector3(); let boxes = [];
const where = (s) => { at.set(...s.home).lerp(at2.set(...s.p), go01).project(camera); return [(at.x + 1) / 2 * innerWidth, (1 - at.y) / 2 * innerHeight, at.z < 1]; };
function named() {
  const P = focus && project(focus), out = []; if (hover) out.push(hover); if (chosen) out.push(chosen);
  if (!focus) { if (namesOn) out.push(...stars.filter((s) => s.kind === 'project')); }
  else if (focus.kind === 'project') { out.push(P); if (namesOn) out.push(...P.kids); if (!P.kids.length) out.push(...P.files.slice(0, 20)); }
  else { out.push(focus); if (namesOn) out.push(...stars.filter((s) => s.kind === 'folder' && s.path.startsWith(focus.path + '/') && s.root === focus.root), ...focus.files.slice(0, 26)); }
  return [...new Set(out)];
}
const tagKey = (s) => [s.name, s.kids?.length, !!s.error, !!s.empty].join('|'); // what a name on the map was made from
function layNames() {
  const edge = $('file').hidden || innerWidth <= 900 ? innerWidth : $('file').getBoundingClientRect().left - page.box().left; const list = named(), seen = new Set(), used = []; if (tasksOn) for (const { id } of TASKS) { const q = byId.get(id); if (q) { const [tx, ty] = where(q); used.push([tx - 16, ty - 34, tx + 190, ty + 16]); } } boxes = []; if (focus) { const [fx, fy] = where(focus); used.push([fx - 15, fy - 15, fx + 15, fy + 15]); if (focus.kind === 'project') for (const s of focus.kids) { const [x, y] = where(s); used.push([x - 6, y - 6, x + 6, y + 6]); } }
  for (const s of list) {
    const [x, y, ok] = where(s); if (!ok || x < -60 || y < -30 || x > innerWidth + 60 || y > innerHeight + 30) continue;
    let t = tags.get(s.id); if (!t) { t = el('div', { className: 'name ' + s.kind + (s.empty ? ' empty' : '') }, s.name); t.key = tagKey(s); if (s.kind === 'project') t.append(el('small', { textContent: s.error ? 'Cannot be read' : s.empty ? 'Nothing in it yet' : [['folder', s.kids.filter((k) => k.kind === 'folder' && !k.deep).length], ['agent', s.kids.filter((k) => k.kind === 'agent').length]].filter((x) => x[1]).map(([w, n]) => `${n} ${w}${n > 1 ? 's' : ''}`).join(', ') })); t.style.setProperty('--c', s.tint); $('names').append(t); t.w = t.offsetWidth; t.h = t.offsetHeight; tags.set(s.id, t); }
    const must = s === hover || s === chosen || s === focus || (!focus && s.kind === 'project'), g = s.kind === 'project' ? 28 : s.kind === 'file' ? 7 : 13, spots = [[-t.w / 2, g], [g, -t.h / 2], [-t.w - g, -t.h / 2], [-t.w / 2, -t.h - g]]; if (t.side === undefined && s.kind === 'project' && s.slot === 'head' && !focus) spots.unshift(spots[3]); else if (t.side) spots.unshift(spots[t.side]);
    let put = null; for (const [dx, dy] of spots) { const b = [x + dx, y + dy, x + dx + t.w, y + dy + t.h]; if (b[0] < 6 || b[2] > edge - 6 || b[1] < 62 || b[3] > innerHeight - 34) { if (!must) continue; b[0] = clamp(b[0], 6, edge - t.w - 6); b[1] = clamp(b[1], 62, innerHeight - t.h - 34); } if (used.every((u) => b[0] > u[2] + 5 || b[2] < u[0] - 5 || b[1] > u[3] + 2 || b[3] < u[1] - 2)) { put = b; t.side = [[-t.w / 2, g], [g, -t.h / 2], [-t.w - g, -t.h / 2], [-t.w / 2, -t.h - g]].findIndex((q) => q[0] === dx && q[1] === dy); break; } }
    if (!put && must) put = [x - t.w / 2, y + g, x + t.w / 2, y + g + t.h]; if (!put) continue;
    used.push(put); seen.add(s.id); t.style.transform = `translate(${put[0].toFixed(1)}px,${put[1].toFixed(1)}px)`; t.classList.toggle('on', s === hover || s === chosen); boxes.push([put, s]);
  }
  for (const [id, t] of tags) t.classList.toggle('show', seen.has(id));
}
const clearNames = () => { for (const t of tags.values()) t.remove(); tags.clear(); };
// the tasks it was given, off until you switch them on
const makeTasks = (list) => list.map(([n, w, c, id]) => { const e = el('div', { className: 'task', hidden: true }, el('i'), el('span', {}, n + ', ', el('b', { textContent: w }))); e.style.setProperty('--c', c); $('names').append(e); return { e, id }; });
let TASKS = makeTasks(tasks);
// setTasks(list): the live tasks, in the same form as `tasks`; the old rings go, the new ones show at their stars
function setTasks(list) { if (!Array.isArray(list) || !list.every((t) => Array.isArray(t) && t.length === 4 && t.every((v) => typeof v === 'string'))) throw new Error('setTasks: a list of [name, state word, colour, star id]'); for (const { e } of TASKS) e.remove(); TASKS = makeTasks(list); $('tasks').hidden = !TASKS.length; wake(); }
const layTasks = () => { for (const { e, id } of TASKS) { const s = byId.get(id); e.hidden = !tasksOn || !s; if (!e.hidden) { const [x, y] = where(s); e.style.transform = `translate(${x}px,${y}px)`; } } };

// ---- mouse and keys
const reach = { project: 34, folder: 17, agent: 17, file: 10 };
function pick(x, y) { for (const [b, s] of boxes) if (x > b[0] && x < b[2] && y > b[1] && y < b[3]) return s; let best = null, score = 1; const P = focus && project(focus);
  for (const s of stars) { if (outside && s.kind !== 'project') continue; if (s.kind === 'file' && (!P || s.slot !== P.slot)) continue; if (s.kind === 'agent' && focus?.kind === 'folder') continue; const [sx, sy, ok] = where(s); if (!ok) continue; const q = Math.hypot(sx - x, sy - y) / reach[s.kind] ; if (q < score) { score = q; best = s; } } return best; }
let drag = null, last = [0, 0];
const setHover = (s) => { if (s === hover) return; hover = s; relight(); }, onBody = () => outside && engine.hitShark(last[0] + page.box().left, last[1] + page.box().top);
canvas.addEventListener('pointerdown', (e) => { if (e.button) return; drag = { x: cx(e), y: cy(e), yaw: goal.yaw, pitch: goal.pitch, far: 0 }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', (e) => { last = [cx(e), cy(e)]; if (drag) { const dx = cx(e) - drag.x, dy = cy(e) - drag.y; drag.far = Math.max(drag.far, Math.hypot(dx, dy)); if (drag.far > 5) { goal.yaw = clamp(drag.yaw - dx * 0.004, -1.1, 1.1); goal.pitch = clamp(drag.pitch + dy * 0.003, -0.6, 0.8); } } else { setHover(pick(...last)); canvas.style.cursor = hover || onBody() ? 'pointer' : 'grab'; } });
canvas.addEventListener('pointerup', (e) => { const d = drag; drag = null; last = [cx(e), cy(e)]; if (d && d.far <= 5) { const s = pick(...last); if (s) open(s); else if (onBody()) go(null); } }); canvas.addEventListener('pointercancel', () => { drag = null; }); canvas.addEventListener('pointerleave', () => setHover(null));
canvas.addEventListener('wheel', (e) => { e.preventDefault(); goal.d = clamp(goal.d * Math.exp(clamp(e.deltaY, -200, 200) * 0.0012), 0.5, outDist() * 1.1); if (outside) { if (goal.d < homeDist() * 1.3) go(null); } else if (!focus && goal.d > homeDist() * 1.2) { if (sharkOn) { const d = goal.d; go('shark'); goal.d = d; } else goal.d = homeDist() * 1.2; } else if (focus && goal.d > homeDist() * 0.82) go(null); }, { passive: false });
function back() { if (!$('menu').hidden || !$('viewmenu').hidden) return closeMenu(); if (!$('file').hidden && $('file').dataset.is === 'text') return showList(); if (focus) go(focus.kind === 'folder' ? up(focus) : null); else if (!outside) go('shark'); }
const up = (s) => (s.deep && byId.get(`${s.root}/${s.path.split('/')[0]}`)) || project(s);
addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (page.root.activeElement === $('q')) { $('hits').hidden = true; $('q').blur(); } else back(); } if (e.key === '/' && page.root.activeElement?.tagName !== 'INPUT') { e.preventDefault(); $('q').focus(); } });
function open(s) { if (!s) return; if (s.kind === 'project' || s.kind === 'folder') go(s); else openFile(s); }

// ---- the side list and the read-only file view
const ago = (t) => { if (!t) return ''; const d = (Date.now() / 1000 - t) / 86400; return d < 1 ? 'today' : d < 2 ? 'yesterday' : `${Math.floor(d)} days ago`; };
const row = (s) => { const b = el('button', { className: 'row ' + s.kind, onclick: () => open(s), onpointerenter: () => setHover(s), onpointerleave: () => setHover(null) }, el('i'), el('span', { textContent: s.name })); b.append(el('small', { textContent: s.kind === 'folder' ? `${s.count} file${s.count > 1 ? 's' : ''}` : ago(s.when) })); return b; };
function showList() {
  const box = $('file'); if (!focus) { box.hidden = true; box.dataset.is = ''; chosen = null; return; } box.hidden = false; box.dataset.is = 'list'; chosen = null; box.replaceChildren(el('h2', { textContent: focus.name })); if (focus.kind === 'project') { const q = focus; box.firstChild.append(el('button', { id: 'dots', textContent: '⋯', ariaLabel: `Settings for ${q.name}`, onclick: () => starMenu(q, ...under('dots')) })); }
  if (focus.error) { box.append(el('p', { textContent: `Mako could not read this project: ${focus.error}` })); return; }
  if (focus.note) box.append(el('p', { className: 'sub', textContent: focus.note }));
  if (focus.empty) { box.append(el('p', { textContent: focus.root ? 'Its folder has no files the map shows yet, so its star stays white.' : 'This project is empty, so its star stays white. Use the dots above to link a folder to it.' })); return; }
  const deep = focus.kind === 'folder', kids = deep ? stars.filter((s) => s.kind === 'folder' && s.root === focus.root && s.path.startsWith(focus.path + '/')) : focus.kids.filter((k) => !k.deep), files = [...focus.files].filter((f) => f.kind === 'file' && (deep || f.parent === focus)).sort((a, b) => (b.when || 0) - (a.when || 0));
  for (const [title, list] of [['Folders', kids.filter((k) => k.kind === 'folder')], ['Agents', kids.filter((k) => k.kind === 'agent')], ['Files, newest first', files]]) if (list.length) { box.append(el('h3', { textContent: title })); box.append(...list.slice(0, 60).map(row)); if (list.length > 60) box.append(el('p', { className: 'sub', textContent: `And ${list.length - 60} more. Use Find to reach them.` })); }
}
let reading = 0;
async function openFile(s) {
  chosen = s; const mine = ++reading, box = $('file'), pre = el('pre', { tabIndex: 0, textContent: 'Opening...' }); box.hidden = false; box.dataset.is = 'text'; relight();
  box.replaceChildren(el('h2', { textContent: s.name }), el('p', { className: 'sub', textContent: `${NAMES[s.root] || s.root}/${s.path}` }), el('p', { className: 'sub', textContent: `Read only${s.when ? ', changed ' + ago(s.when) : ''}` }), pre, el('button', { textContent: 'Back to the list', onclick: () => { showList(); relight(); } }));
  try { const r = await api.file(s.id), t = r?.ok === true ? r.text : r?.error || 'Could not read it: Mako did not answer.'; if (mine === reading) pre.textContent = t || '(This file is empty.)'; } catch (e) { if (mine === reading) pre.textContent = 'Could not read it: ' + e.message; }
}
function trail() { const t = $('trail'); t.replaceChildren(); const add = (n, s) => { if (t.children.length) t.append(el('span', { textContent: '›' })); t.append(el('button', { textContent: n, onclick: () => go(s), ariaCurrent: (s === 'shark' ? outside : !outside && s === focus) ? 'location' : null })); }; if (sharkOn) add('Shark', 'shark'); if (!outside) add('Nebula', null); if (focus) { const c = [focus]; while (c[0].kind !== 'project') c.unshift(up(c[0])); for (const s of c) add(s.name, s); } }

// ---- find
let hits = [], cur = 0; const KIND = { project: 'Project', folder: 'Folder', agent: 'Agent', file: 'File' };
function find() { const q = $('q').value.trim().toLowerCase(), words = q.split(/\s+/); hits = !q ? [] : stars.filter((s) => { const h = (s.name + ' ' + s.path + ' ' + (NAMES[s.root] || s.root || '')).toLowerCase(); return words.every((w) => h.includes(w)); }).map((s) => [s, { project: 0, folder: 1, agent: 1, file: 2 }[s.kind] + (s.name.toLowerCase().startsWith(q) ? -3 : s.name.toLowerCase().includes(q) ? -1 : 0)]).sort((a, b) => a[1] - b[1] || a[0].name.length - b[0].name.length).slice(0, 12).map((x) => x[0]); cur = 0; drawHits(); }
function drawHits() { const u = $('hits'); u.hidden = !$('q').value.trim(); u.replaceChildren(...(hits.length ? hits.map((s, i) => { const l = el('li', { role: 'option', onpointerdown: (e) => { e.preventDefault(); reachStar(s); } }, s.name, el('small', { textContent: `${KIND[s.kind]}${s.root ? ' in ' + (NAMES[s.root] || s.root) : ''}${s.path.includes('/') ? ', ' + s.path : ''}` })); l.setAttribute('aria-selected', i === cur); return l; }) : [el('li', { textContent: 'Nothing on the map has that name.' })])); }
function reachStar(s) { $('hits').hidden = true; $('q').blur(); if (s.kind === 'project' || s.kind === 'folder') return go(s); const p = s.kind === 'agent' ? project(s) : s.parent; go(p); openFile(s); }
$('q').addEventListener('input', find); $('q').addEventListener('focus', find); $('q').addEventListener('blur', () => { $('hits').hidden = true; });
$('q').addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cur = clamp(cur + (e.key === 'ArrowDown' ? 1 : -1), 0, Math.max(0, hits.length - 1)); drawHits(); } if (e.key === 'Enter' && hits[cur]) reachStar(hits[cur]); });

// ---- one small menu: right-click a star, or the dots and plus buttons. It only changes the map, never a file.
const nameOf = (u) => u.name || NAMES[u.root] || u.root;
function changed(msg, undo) { if (page.closed()) return; clearNames(); hover = chosen = null; const id = focus?.id; const was = outside; focus = null; rebuild(); go((id && byId.get(id)) || (was ? 'shark' : null)); save(); if (msg) toast(msg, undo); else hint(); }
// gone: what a menu still does when it is closed without a choice. A folder picked in Windows' window joins the map with
// its own name and the first free place, also when its name or place box is closed (S98, #848).
let gone = null;
function closeMenu() { const g = gone; gone = null; if (g) setTimeout(g); $('menu').hidden = true; $('viewmenu').hidden = true; for (const b of ['add', 'view']) $(b).setAttribute('aria-expanded', 'false'); }
function showMenu(x, y, title, items) {
  closeMenu(); const m = $('menu'); m.replaceChildren(el('small', { textContent: title }), ...items.map(([label, act, soft]) => { const b = el('button', { textContent: label, className: soft ? 'soft' : '', onclick: () => { gone = null; closeMenu(); act(); } }); b.setAttribute('role', 'menuitem'); return b; }));
  m.hidden = false; m.style.left = clamp(x, 8, innerWidth - m.offsetWidth - 8) + 'px'; m.style.top = clamp(y, 8, innerHeight - m.offsetHeight - 8) + 'px'; m.querySelector('button')?.focus({ preventScroll: true });
}
const freeRoots = () => data.roots.map((q) => q.id).filter((id) => !Object.values(slots).some((q) => q?.root === id));
function askName(x, y, done, start = '', title = 'Name the new project', kept = null) { showMenu(x, y, title, []); gone = kept; const i = el('input', { placeholder: 'Type a name, then Enter', maxLength: 40, ariaLabel: title }); i.value = start; i.onkeydown = (e) => { if (e.key === 'Enter' && i.value.trim()) { e.preventDefault(); /* the Enter must not also press the next menu's first button */ gone = null; closeMenu(); done(i.value.trim()); } }; $('menu').append(i); i.focus(); i.select(); }
// Mako's own folder window opens; only a folder picked there can join the map
async function askFolder(x, y, done) { let r; try { r = await api.addFolder(); } catch (e) { r = { ok: false, error: e.message }; } if (r?.cancelled) return; if (r?.ok !== true) return toast(r?.error || 'Mako did not answer.'); if (Object.values(slots).some((q) => q?.root === r.id)) return toast('That folder is on the map already.'); if (!data.roots.some((q) => q.id === r.id)) data.roots.push({ id: r.id, kind: r.kind }); askName(x, y, (name) => { NAMES[r.id] = name; done(r.id); }, NAMES[r.id] || r.id, undefined, () => done(r.id, true)); }
// A project moves with its small stars: each saved place shifts by the same offset as the project's own (S98, #848).
const slotAt = (k) => SLOTS.find((q) => q.key === k);
const shift = (u, from, to) => { if (!u?.root) return; const a = slotAt(from).at, b = slotAt(to).at; for (const id of Object.keys(places)) if (id.startsWith(u.root + '/')) places[id] = places[id].map((v, i) => +(v + b[i] - a[i]).toFixed(4)); };
function moveTo(from, to) { if (from === to || !slots[from] || !slotAt(to)) return; const a = slots[from], b = slots[to] || null; shift(a, from, to); shift(b, to, from); slots[to] = a; slots[from] = b;
  if (focus?.id === `slot:${from}`) focus = { id: `slot:${to}` }; else if (focus?.id === `slot:${to}`) focus = { id: `slot:${from}` }; changed(`${nameOf(a)} is at ${slotAt(to).title} now${b ? `, and ${nameOf(b)} took its old place` : ''}.`); }
// Where a new project goes: the free places first; a taken one moves its project to the first free place.
function askPlace(x, y, name, done, kept = false) { const free = SLOTS.filter((q) => !slots[q.key]); if (!free.length) return toast(`All ${SLOTS.length} places are taken. Take a project off the map first.`);
  showMenu(x, y, `Where should ${name} go?`, [...free.map((q) => [q.title, () => done(q.key)]), ...SLOTS.filter((q) => slots[q.key]).map((q) => [`${q.title} (${nameOf(slots[q.key])} moves to ${free[0].title})`, () => done(q.key)])]); if (kept) gone = () => done(free[0].key); }
function addMenu(x, y) {
  const free = SLOTS.find((q) => !slots[q.key]); if (!free) return showMenu(x, y, `All ${SLOTS.length} places are taken. Take a project off the map first.`, []);
  const put = (u, how) => { const place = async (key) => { if (u.root && Object.values(slots).some((q) => q?.root === u.root)) return toast('That folder is on the map already.');  const free = SLOTS.find((q) => !slots[q.key]); if (!free) return toast(`All ${SLOTS.length} places are taken. Take a project off the map first.`); if (slots[key]) { shift(slots[key], key, free.key); slots[free.key] = slots[key]; } if (u.root && lastAt[u.root] && lastAt[u.root] !== key) shift(u, lastAt[u.root], key); slots[key] = u; changed((await reread()) && `${nameOf(u)} is on the map.`); };
    if (how !== 'now') return askPlace(x, y, nameOf(u), place, how === 'kept'); const free = SLOTS.find((q) => !slots[q.key]); return free ? place(free.key) : toast(`All ${SLOTS.length} places are taken. Take a project off the map first.`); };
  showMenu(x, y, 'Add a project', [...freeRoots().map((id) => [NAMES[id] || id, () => put({ root: id })]), ['Choose a folder…', () => askFolder(x, y, (id, closed) => put({ root: id }, closed ? 'now' : 'kept'))], ['New empty project', () => askName(x, y, (name) => put({ name }))], ...(freeRoots().length ? [['Forget a folder…', () => showMenu(x, y, 'Forget which folder? Its files are untouched.', freeRoots().map((id) => [NAMES[id] || id, () => forget(id)])), true]] : [])]);
}
// Forget a folder that is off the map: Mako lets go of it, with its name and its stars' places. Its files are untouched (S98, #848).
async function forget(id) { const n = NAMES[id] || id; if (Object.values(slots).some((q) => q?.root === id)) return toast(`${n} is on the map. Take it off first.`);
  clearTimeout(saveT); saveT = 0; remember(); const keep = Object.fromEntries(Object.entries(places).filter(([k]) => !k.startsWith(id + '/'))), names = { ...NAMES }, last = { ...lastAt }; delete names[id]; delete last[id];
  let r; try { r = await api.save({ slots, places: keep, names, last, forget: [id] }); } catch (e) { r = { ok: false, error: e.message }; } if (r?.ok !== true) return toast(`Could not forget ${n} (${r?.error || 'Mako did not answer'}).`);
  places = keep; delete NAMES[id]; delete lastAt[id]; changed((await reread()) && `Mako forgot the folder ${n}. Its files are untouched.`); }
function starMenu(s, x, y) {
  if (s.kind !== 'project') return showMenu(x, y, s.name, [['Open', () => open(s)]]);
  const u = slots[s.slot], name = nameOf(u), roots = freeRoots(), items = s === focus ? [] : [['Open', () => go(s)]];
  const link = async (id) => { if (Object.values(slots).some((q) => q?.root === id)) return toast('That folder is on the map already.'); if (lastAt[id] && lastAt[id] !== s.slot) shift({ root: id }, lastAt[id], s.slot); slots[s.slot] = { root: id, name }; changed((await reread()) && `${name} is linked.`); }; if (!u.root) items.push(['Link a folder', () => showMenu(x, y, `Folder for ${name}`, [...roots.map((id) => [NAMES[id] || id, () => link(id)]), ['Choose a folder…', () => askFolder(x, y, link)]])]);
  if (u.root && s.error && api.relink) items.push(['Find its folder again', async () => { let r; try { r = await api.relink(u.root); } catch (e) { r = { ok: false, error: e.message }; } if (r?.cancelled) return; if (r?.ok !== true) return toast(r?.error || 'Mako did not answer.'); const k = data.roots.find((q) => q.id === u.root); if (k) k.kind = r.kind; changed((await reread()) && `${name} has its folder again.`); }]);
  items.push(['Move to…', () => showMenu(x, y, `Move ${name} to`, SLOTS.filter((q) => q.key !== s.slot).map((q) => [q.title + (slots[q.key] ? ` (swap with ${nameOf(slots[q.key])})` : ''), () => moveTo(s.slot, q.key)]))]);
  items.push(['Rename', () => askName(x, y, (n) => { slots[s.slot] = { ...u, name: n }; if (u.root) NAMES[u.root] = n; changed(`${name} is called ${n} now.`); }, name, `Rename ${name}`)]);
  items.push(['Take off the map', () => { slots[s.slot] = null; changed(`${name} is off the map. Its files are untouched.`, async () => { if (slots[s.slot]) return toast('Another project has that place now. Press + to add this one again.'); slots[s.slot] = u; changed((await reread()) && `${name} is back.`); }); }, true]); showMenu(x, y, name, items);
}
canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); const s = pick(cx(e), cy(e)); if (s) starMenu(s, cx(e), cy(e)); else addMenu(cx(e), cy(e)); });
addEventListener('pointerdown', (e) => { if (!e.composedPath()[0].closest?.('.menu, #add, #view, #dots')) closeMenu(); }, true);
const under = (id) => { const q = $(id).getBoundingClientRect(), p = page.box(); return [q.left - p.left, q.bottom - p.top + 6]; };
$('add').onclick = () => { const was = $('add').getAttribute('aria-expanded') === 'true'; closeMenu(); if (!was) { addMenu(...under('add')); $('add').setAttribute('aria-expanded', 'true'); } };
$('view').onclick = () => { const was = !$('viewmenu').hidden; closeMenu(); $('viewmenu').hidden = was; $('view').setAttribute('aria-expanded', !was); };
const press = (id, on, act) => { const b = $(id); b.setAttribute('aria-pressed', on); b.onclick = () => { const v = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', v); act(v); }; };
press('shark', sharkOn, (v) => { sharkOn = v; pref.set('shark', v ? 'on' : 'off'); if (v ? !focus : outside) go(v ? 'shark' : null); else trail(); }); press('names-on', namesOn, (v) => { namesOn = v; pref.set('names', v ? 'on' : 'off'); wake(); }); press('tasks', false, (v) => { tasksOn = v; wake(); }); $('tasks').hidden = !TASKS.length;

rebuild(); trail(); engine.resize(); addEventListener('resize', (box) => { innerWidth = box.width; innerHeight = box.height; engine.resize(); if (!focus) goal.d = outside ? outDist() : homeDist(); wake(); });
let prev = performance.now(), frames = 0, mark = prev;
// The pace (S98, #848): `fps` frames a second (shark-shape.js's FRAME_RATES; 'max' and 'auto' are every frame the
// display gives), up to 60 while the camera flies or Blue drags; under reduced motion a frame only when something
// changed. pause() stops drawing; a lost graphics context waits to come back; a draw that throws stops the loop once.
const RATES = ['30', '60', '120', '144', 'max', 'auto']; let fps = '30', held = false, lastDraw = -1e9, lost = false, lostT = 0; const sharkIn = { state: 'idle', voice: 0 };
function wake() { dirty = true; }
// kept from the start: a lost context gives out no extension, so "Try again" could not ask for it then
const loseExt = (() => { try { return engine.renderer.getContext().getExtension('WEBGL_lose_context'); } catch { return null; } })();
const flying = () => !!drag || Math.abs(cam.d / goal.d - 1) > 0.002 || cam.t.distanceTo(goal.t) > 0.002 || Math.abs(cam.yaw - goal.yaw) > 0.0005 || Math.abs(cam.pitch - goal.pitch) > 0.0005 || Math.abs(sharkA - (sharkOn ? 1 : 0)) > 0.002;
const gap = (moving) => { const f = fps === 'max' || fps === 'auto' ? Infinity : Number(fps); return 1000 / (moving ? Math.max(f, 60) : f); };
function setFrameRate(v) { if (!RATES.includes(String(v))) return false; fps = String(v); wake(); return true; }
const pause = () => { held = true; }, resume = () => { held = false; wake(); };
function stopped(m) { if (broken) return; broken = true; fail(m); }
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; clearTimeout(lostT); lostT = setTimeout(() => { if (!lost || broken) return; fail('The graphics card stopped drawing the map.'); $('stop').append(el('button', { textContent: 'Try again', onclick: () => { $('stop').hidden = true; clearTimeout(lostT); lostT = setTimeout(() => { if (lost && !broken) { fail('The graphics card still does not draw the map. Close the map and open it again.'); } }, 5000); try { if (!loseExt) throw new Error('this window cannot ask for it'); loseExt.restoreContext(); } catch (err) { stopped('The map could not draw again (' + err.message + '). Close the map and open it again.'); } } })); }, 5000); });
canvas.addEventListener('webglcontextrestored', () => { lost = false; clearTimeout(lostT); if (!broken) $('stop').hidden = true; wake(); });
function tick(now) { if (page.closed() || broken) return; requestAnimationFrame(tick); if (!page.shown() || held || lost) { prev = now; return; } const moving = flying(); if (quiet && !dirty && !moving) { prev = now; return; } if (now - lastDraw < gap(moving) - 2) return; lastDraw = now; dirty = false; const dt = Math.min(100, now - prev); prev = now;
  try { engine.draw({ state: sharkIn.state, dt, voice: sharkIn.voice, motion: !quiet }); } catch (e) { stopped('The picture stopped (' + (e.kind || e.message) + '). Close the map and open it again.'); return; } layNames(); layTasks(); frames++; if (now - mark > 1000) { page.body.dataset.fps = Math.round(frames * 1000 / (now - mark)); frames = 0; mark = now; } }
// setShark({ state, voice }): Mako's own state for the shark, and how loud it speaks (0 to 1)
function setShark({ state, voice } = {}) { if (state !== undefined) { if (!['idle', 'listening', 'thinking', 'speaking'].includes(state)) throw new Error('setShark: state is idle, listening, thinking or speaking'); sharkIn.state = state; } if (voice !== undefined) { if (!Number.isFinite(voice)) throw new Error('setShark: voice is a number'); sharkIn.voice = clamp(voice, 0, 1); } wake(); }
requestAnimationFrame(tick);
// ---- the list of files is read again while the map is open; you stay where you are
async function refresh() {
  let next; try { next = await api.data(); if (next?.ok !== true) throw new Error(next?.error || 'Mako did not answer'); } catch (e) { toast('Could not read the projects again: ' + e.message); return false; }
  if (page.closed() || next.stamp === data.stamp) return false; if (!$('menu').hidden) return false; /* an open menu stays under Blue's hand: the next read brings the new list (S98, #1097) */ data = next; const at = focus?.id, open1 = chosen?.id, top = $('file').scrollTop, text = $('file').dataset.is === 'text'; hover = null; rebuild();
  for (const [id, t] of tags) { const s = byId.get(id); if (!s || tagKey(s) !== t.key) { t.remove(); tags.delete(id); } }
  if (!$('hits').hidden) find(); else hits = []; // the Find list held the old stars (S98, #848)
  if (at && !byId.get(at)) { go(outside ? 'shark' : null); return true; } focus = at ? byId.get(at) : null; chosen = open1 ? byId.get(open1) || null : null; if (!text) { showList(); $('file').scrollTop = top; } relight(); trail(); return true;
}
page.every(30000, refresh); hint();
const brain = { sharkShown: () => scene.children.some((c) => c.type === "Group" && c.children.length > 5 && c.visible), get outside() { return outside; }, get stars() { return stars; }, get focus() { return focus; }, get slots() { return slots; }, places: () => places, go, open, where, cam, goal, byId: (id) => byId.get(id), still() { sway.t = 0; }, boxes: () => boxes, hitBody: (x, y) => { const p = page.box(); return engine.hitShark(x + p.left, y + p.top); }, refresh, page, setFrameRate, pause, resume, setTasks, setShark, moveTo, get fps() { return fps; }, dispose() { page.close(); return left; } };
let left = Promise.resolve(true); page.atClose(() => { if (saveT) left = saveNow(); clearTimeout(toastT); neb.U.map.value.dispose(); drawn.dispose(); engine.dispose(); });
if (args.get('look') === 'in') go(null); else if (args.get('look')) { const s = byId.get(args.get('look')); if (s) go(s); }
return brain;
}
