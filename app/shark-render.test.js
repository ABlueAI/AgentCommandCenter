'use strict';
// Run: node app/shark-render.test.js
// S18: the approved shark, drawn by the real renderer (shark-render-harness.js, software WebGL).
// It must face right with its orange core, sit where the approved picture has it, show each state
// at once in a still frame, redraw on resize with no draw call, turn under drag and zoom, apply
// every look and setting, and refuse a shape that was not checked. Passing these is not proof of
// likeness: a person compares the pictures (MAKO_SHOT_DIR, see the harness) before the PR is ready.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const near = (p, x, y, tol) => !!p && Math.hypot(p.x - x, p.y - y) <= tol;

process.stdout.write('\nthe wiring (app.js and styles.css)\n');
{
  const appJs = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
  const start = appJs.indexOf('function startShark(');
  const body = appJs.slice(start, appJs.indexOf('\nfunction ', start + 10));
  assert(/onView: \(\) => \{ if \(sharkClock\) sharkClock\.start\(\); \}/.test(body), 'startShark passes onView, so a drag or zoom asks the clock for a frame');
  assert(/onError: \(kind\) => \{ if \(mine !== null && sharkRenderer !== mine\) return; if \(sharkClock\) sharkClock\.fail\(kind\); else sharkFailed\(kind\); \}/.test(body) && /log: \(line\) => appendLog\(line\)/.test(body), 'startShark passes onError (the clock stops and the stage says why; an older renderer\'s error is ignored) and log (refused looks reach Logs)');
  assert(!/geo:/.test(body), 'startShark no longer passes the old mesh module (geo)');
  assert(/if \(brainStage\.state\(\)\.paused\) sharkClock\.pause\(\);\s*\n(?:\s*\/\/[^\n]*\n)*\s*sharkClock\.start\(\);/.test(body), 'a new clock takes the view\'s pause before it starts (a restart after a graphics reset keeps a paused view still)');
  assert(/if \(res\.shape\) startShark\(res\.shape\)/.test(appJs), 'the renderer gets the loader\'s checked inner shape (res.shape), not the file');
  const css = fs.readFileSync(path.join(__dirname, 'renderer', 'styles.css'), 'utf8');
  const rule = (sel) => { const m = css.match(new RegExp(`^${sel.replace('.', '\\.')} \\{([^}]*)\\}`, 'm')); return m ? m[1] : ''; };
  assert(/height: clamp\(360px, 47vh, 620px\)/.test(rule('.mk-stage-field')), 'the stage is clamp(360px, 47vh, 620px) tall');
  assert(/width: 100%/.test(rule('.mk-shark-host')) && /height: 100%/.test(rule('.mk-shark-host')) && !/pointer-events/.test(rule('.mk-shark-host')), 'the canvas host fills the stage and takes the pointer');
  assert(/position: static/.test(rule('.mk-shark-host')), 'the canvas host is in flow, so it paints behind the positioned lines, nodes and label');
  const canvasRule = rule('.mk-shark-canvas');
  assert(!/mix-blend-mode|mask-image/.test(canvasRule) && /cursor: grab/.test(canvasRule) && /touch-action: none/.test(canvasRule), 'no blend mode or oval mask; the canvas can be dragged');
}

let electronPath = null;
try { electronPath = require('electron'); } catch { electronPath = null; }
assert(typeof electronPath === 'string' && electronPath.length > 0, 'the existing Electron dependency provides the executable');
const childEnv = Object.assign({}, process.env);
delete childEnv.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'shark-render-harness.js')];
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(electronPath, args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 240000 });
let report = null;
try { report = JSON.parse(String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'))); } catch { report = null; }
assert(report !== null, 'the harness produced a JSON report');
if (!report) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal}\nstderr tail:\n${String(run.stderr || '').split('\n').slice(-25).join('\n')}\n`);
  process.stdout.write(`\nshark-render: ${passed} passed, ${failed} failed\n`);
  process.exit(1);
}
assert(report.ok === true, `the harness ran to the end (fatal: ${JSON.stringify(report.fatal)})`);
eq(report.consoleErrors, [], 'no console errors');
const o = report.out || {};

process.stdout.write('\nthe module and its refusals\n');
eq(o.ready, true, 'the renderer module and the shape module load');
eq(o.api, ['LOOKS', 'STATES', 'create'], 'window.ccSharkRenderer publishes create, STATES and LOOKS');
eq((o.looks || []).length, 15, 'all 15 looks of the approved page');
eq(o.refuseFile, 'shape-not-checked', 'the whole shape file (not the checked inner shape) is refused');
eq(o.refuseNoHost, 'deps-missing', 'no host is refused');
eq(o.refuseUnsupported, ['shape-unsupported', 'shape-unsupported', 'shape-unsupported'], 'a checked shape the approved geometry can\'t draw (4 gills, flat gill angles, mouth corner not behind its front) is refused, not drawn with holes');
eq(o.canvasesAfterRefusals, 0, 'a refused create leaves no canvas behind');
eq(o.looksFrozen, true, 'the published looks can\'t be changed');
const st = o.settings || {};
eq([st.shape, st.name, st.shell, st.path, st.show], ['B3', 'Dusk', '#2a66ff', 'cruise', { shark: true, glow: true, stars: true }], 'it starts as the approved design: B3, Dusk, cruise, everything shown');

process.stdout.write('\nthe approved picture: 1230 x 992, idle, 9 frames of 33.333 ms\n');
const I = o.idle || {};
eq([I.w, I.h], [1230, 992], 'drawn at the approved page\'s size');
assert(near(I.snout, 995, 480, 12), `the snout is at (995, 480) within 12 px (got ${JSON.stringify(I.snout)})`);
assert(near(I.dorsal, 565, 323, 12), `the dorsal tip is at (565, 323) within 12 px (got ${JSON.stringify(I.dorsal)})`);
assert(near(I.upperTail, 65, 326, 12), `the upper tail tip is at (65, 326) within 12 px (got ${JSON.stringify(I.upperTail)})`);
assert(near(I.lowerTail, 99, 604, 12), `the lower tail tip is at (99, 604) within 12 px (got ${JSON.stringify(I.lowerTail)})`);
assert(I.orange >= 300, `the orange core is there (${I.orange} orange pixels)`);
// Facing right: the forked tail is the left edge (its two tips far apart, top and bottom), the
// single snout point is the right edge, and the orange core sits right of the shark's middle.
// Facing left, the leftmost upper and lower points would both be the snout, close together.
const facesRight = (L) => !!(L && L.box && L.orangeX !== null && L.snout && L.upperTail && L.lowerTail
  && L.lowerTail.y - L.upperTail.y > 0.5 * (L.box.maxY - L.box.minY)
  && L.orangeX > (L.box.minX + L.box.maxX) / 2);
assert(facesRight(I), `it faces right: the tail fork on the left, the core toward the snout (core x ${I.orangeX && I.orangeX.toFixed(0)}, box ${JSON.stringify(I.box)})`);
assert((I.corners || []).every(([r, g, b]) => b > r && b > g && Math.max(r, g, b) < 80), 'dark blue water around the shark');
assert(I.white < 0.03 * I.w * I.h, `no white haze (${I.white} white pixels)`);

process.stdout.write('\nthe four states\n');
const hashes = ['idle', 'listening', 'thinking', 'speaking'].map((k) => (k === 'idle' ? I : o[k] || {}).hash);
eq(new Set(hashes).size, 4, 'each state draws its own picture');
assert(['listening', 'thinking', 'speaking'].every((k) => o[k] && o[k].snout && o[k].lowerTail && o[k].upperTail && o[k].lowerTail.y - o[k].upperTail.y > 0.5 * (o[k].box.maxY - o[k].box.minY)), 'the tail fork is on the left in every state');
const S = o.still || {};
eq(new Set(['idle', 'listening', 'thinking', 'speaking'].map((k) => (S[k] || {}).hash)).size, 4, 'reduced motion, dt 0: each state shows at once in its still frame');
assert(['listening', 'thinking', 'speaking'].every((k) => S[k] && S.idle && S[k].mean > S.idle.mean), 'and every active state is brighter than idle');
const [hush, loud] = [(o.stillAfter || {})[0] || {}, (o.stillAfter || {})[1] || {}];
assert(loud.moving > 1.1 * hush.moving, `moving, a loud voice is brighter than a silent one (${loud.moving} and ${hush.moving})`);
assert(Math.abs(loud.still - hush.still) < 0.02 * hush.still, `reduced motion: both leave the same steady glow (${loud.still} and ${hush.still})`);
assert(facesRight(S.idle), 'the still frame faces right with its core');

process.stdout.write('\ndrag, wheel zoom and double-click reset (real input)\n');
const v = o.view || {};
assert(v.v1 > v.v0 && v.dragged !== v.before, `a drag turns the view and asks for a frame (onView ${v.v0} -> ${v.v1})`);
assert(v.v2 > v.v1 && v.zoomed !== v.dragged, 'the wheel zooms and asks for a frame');
eq(o.wheelPrevented, true, 'the wheel over the shark does not scroll the page (its default is prevented)');
assert(v.v3 > v.v2 && v.reset === v.before, 'a double-click resets to the exact starting picture');

process.stdout.write('\nsetLook\n');
assert((o.lookResults || []).length === 15 && o.lookResults.every(([, ok, applied]) => ok === true && applied === true), 'every look applies, its name included');
eq(o.unknownLook, { r: false, same: true }, 'an unknown look is refused and changes nothing');
eq(o.everyKey, { ok: true, wrong: [], shapeKept: 'B3' }, 'every setting applies; the shape is not a setting');
const REASONS = ['water must be a number from 0 to 1', 'rim must be a number from 0 to 4', 'core must be a number from 0 to 4', 'bloom must be a number from 0 to 4', 'eye must be a number from 0.1 to 4',
  'hot must be a colour like #2a66ff', 'path must be one of cruise, loop, eight', 'show.glow must be true or false', 'show must be an object of switches', 'look is not one of the looks',
  'water must be a number from 0 to 1', 'show.glow must be true or false', 'show must be an object of switches', 'pectoral must be a number from 0.1 to 4', 'nebula must be a number from 0 to 1', 'sparkles must be a number from 0 to 1',
  'a look must be a name or an object of settings', 'a look must be a name or an object of settings'];
eq(o.badValues, REASONS.map((why) => ({ r: false, same: true, logs: [`[shark] REFUSED: the look was not changed: ${why}\n`] })), 'a value of the wrong kind or out of range changes nothing and says why in Logs');
eq(o.goodLogs, { r: true, wrong: [], logs: [] }, 'values at the ends of their ranges apply, with no log line');
const sh = o.show || {};
assert(sh.all && sh.all.orange > 0 && sh.noGlow && sh.noGlow.orange === 0 && sh.noGlow.litCount > 0.3 * sh.all.litCount, 'show.glow off hides the core and keeps the shark');
assert(sh.none && sh.none.litCount < 0.01 * sh.all.litCount, 'show all off leaves only the water');
eq(sh.showKept, { shark: false, glow: false, stars: false }, 'the show switches are kept');

process.stdout.write('\na wide stage: resize redraws at once, and the shark stays large\n');
const W = o.wide || {};
eq([W.w, W.h], [1300, 470], 'the canvas follows the host');
assert(W.litCount > 0 && W.orange > 0, 'resize drew a new picture with no draw call (as when the view is paused)');
assert(W.box && (W.box.maxX - W.box.minX) > 0.4 * W.w && (W.box.maxX - W.box.minX) < 0.6 * W.w, `the fit rule: the shark is about half the stage's width (${W.box && W.box.maxX - W.box.minX} of ${W.w} px)`);
assert(facesRight(W), 'and faces right');
eq(o.disposed, 0, 'dispose removes the canvas');

process.stdout.write('\nfailures are reported and leave nothing behind\n');
const rt = o.resizeThrows || {};
eq(rt.resize, { errors: ['draw-failed'], threw: 0, clockThrew: 0 }, 'a redraw that throws during resize is reported once as draw-failed');
eq(rt.clock, { errors: [], threw: 0, clockThrew: 1 }, 'after the clock\'s own draw failed (the clock reports it), a resize does not report it again');
eq(rt.said, ['shark-renderer: draw-failed in resize: Error: planted'], 'and the console gets the cause');
eq(o.lateFailure, { kind: 'tap-missing', during: 1, left: 0 }, 'a create that fails after adding its canvas takes the canvas out again');
const sf = o.shaderFailure || {};
assert((sf.errors || []).length > 0 && sf.errors.every((k) => k === 'shader-failed'), `a shader that won't compile is reported as shader-failed (got ${JSON.stringify(sf.errors)})`);
assert((sf.said || []).some((l) => /shader-failed: .*\| vertex: compiled, .*\| fragment: did not compile, .*planted_error/s.test(l)), `and the console gets that shader's own compile log (got ${JSON.stringify(sf.said).slice(0, 400)})`);

eq(o.contextRestore, { ext: true, errors: ['webgl-context-lost'], restored: 1, why: 'restored' }, 'a graphics reset is reported as webgl-context-lost, and the graphics coming back reach onRestored once');

process.stdout.write(`\nshark-render: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
