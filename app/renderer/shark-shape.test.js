'use strict';
// Run: node app/renderer/shark-shape.test.js
// S18: the shark's shape file (good, bad and missing file, fallback to the last good shape) and
// its clock (the four states, 30 fps by default, pause, hidden means stopped, reduced motion).

const fs = require('fs');
const path = require('path');
const S = require('./shark-shape');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const TEXT = fs.readFileSync(path.join(__dirname, '..', 'assets', 'shark', 'shark-shape-B3.json'), 'utf8');
const good = () => JSON.parse(TEXT);
const withShape = (fn) => { const d = good(); fn(d.shape, d); return JSON.stringify(d); };

process.stdout.write('\nthe shipped B3 shape file\n');
{
  const r = S.parseShape(TEXT);
  assert(r.ok === true, 'shark-shape-B3.json is a valid mako-shark-shape/1 file');
  eq(r.shape && [r.shape.id, r.shape.name], ['B3', 'Heavy'], 'it is B3, Heavy');
  assert(Object.isFrozen(r.shape) && Object.isFrozen(r.shape.body.s), 'the loaded shape cannot be changed by the renderer');
  // The renderer is handed this inner object (app.js passes the loader's res.shape), never the whole
  // file: the approved code reads shape.body, shape.fins and so on straight off it.
  assert(r.shape.format === undefined && Array.isArray(r.shape.body.s) && typeof r.shape.fins === 'object' && r.shape.pectoral && r.shape.mouth,
    'the checked shape is the inner object the renderer reads (body, fins, pectoral, mouth), not the file');
}

process.stdout.write('\nbad files are refused with a reason\n');
{
  eq(S.parseShape('{nope').reason, 'not-json', 'not JSON');
  eq(S.parseShape(' '.repeat(S.MAX_BYTES + 1)).reason, 'too-large', 'over 64 KB');
  eq(S.parseShape(withShape((_s, d) => { d.format = 'mako-shark-shape/2'; })).reason, 'wrong-format', 'another format');
  eq(S.parseShape(withShape((s) => { s.body.top.pop(); })).reason, 'body-lengths', 'body arrays of different lengths');
  eq(S.parseShape(withShape((s) => { s.body.s[3] = s.body.s[2]; })).reason, 'body-s-order', 'body positions not increasing');
  eq(S.parseShape(withShape((s) => { s.body.top[2] = 'x'; })).reason, 'body-depth', 'a non-number depth');
  eq(S.parseShape(withShape((s) => { s.body.wr[1] = -1; })).reason, 'body-width', 'a negative width ratio');
  eq(S.parseShape(withShape((s) => { s.fins.dorsalLead = [[0.4, 0.1]]; })).reason, 'fin-edge', 'a fin edge with one point');
  eq(S.parseShape(withShape((s) => { s.fins.upperLead[0] = [0.4, 9]; })).reason, 'fin-point', 'a fin point off the scale');
  eq(S.parseShape(withShape((s) => { delete s.fins.analTrail; })).reason, 'fin-edge', 'a missing fin');
  eq(S.parseShape(withShape((s) => { s.pectoral.s1 = s.pectoral.s0; })).reason, 'pectoral', 'a pectoral with no length along the body');
  eq(S.parseShape(withShape((s) => { s.id = '<b>'; })).reason, 'bad-id', 'an id that isn\'t a short plain name');
  eq(S.parseShape('[]').reason, 'not-an-object', 'an array');
}

process.stdout.write('\nloader: a bad or missing file falls back to the last good shape, logged\n');
(async () => {
  const logs = [];
  const L = S.createShapeLoader({ log: (l) => logs.push(l) });
  const missingFirst = await L.load(() => Promise.reject(new Error('ENOENT')));
  eq([missingFirst.ok, missingFirst.reason, missingFirst.shape, missingFirst.fellBack], [false, 'missing', null, false], 'missing with no good shape yet: refused, nothing to draw');
  const ok = await L.load(() => Promise.resolve(TEXT));
  eq([ok.ok, ok.shape.id], [true, 'B3'], 'a good file loads');
  const bad = await L.load(() => Promise.resolve('{"format":"x"}'));
  eq([bad.ok, bad.reason, bad.shape && bad.shape.id, bad.fellBack], [false, 'wrong-format', 'B3', true], 'a bad file: refused, the last good shape stays');
  const missing = await L.load(() => Promise.reject(new Error('ENOENT')));
  eq([missing.ok, missing.reason, missing.fellBack], [false, 'missing', true], 'a missing file: refused, the last good shape stays');
  assert(logs.length === 3 && logs.every((l) => /^\[shark\] REFUSED: shape file /.test(l)), 'each refusal is logged, never silent');
  assert(!logs.some((l) => l.includes('"format":"x"')), 'the log never echoes the file');

  process.stdout.write('\nclock: four states, 30 fps, pause, hidden, reduced motion\n');
  let t = 0;
  let queued = [];
  let nextId = 1;
  const env = { hidden: false, reduced: false };
  const drawn = [];
  const clockLogs = [];
  const C = S.createSharkClock({
    draw: (f) => drawn.push(f), now: () => t,
    requestFrame: (cb) => { const id = nextId++; queued.push({ id, cb }); return id; },
    cancelFrame: (id) => { queued = queued.filter((q) => q.id !== id); },
    isHidden: () => env.hidden, prefersReducedMotion: () => env.reduced, log: (l) => clockLogs.push(l),
  });
  // A 60 Hz display for one second.
  const runFor = (ms) => { const end = t + ms; while (t < end) { t += 1000 / 60; const q = queued; queued = []; for (const f of q) f.cb(); } };
  C.start();
  runFor(1000);
  assert(drawn.length >= 29 && drawn.length <= 31, `30 fps by default on a 60 Hz display (drew ${drawn.length} frames in 1 s)`);
  eq(C.state().state, 'idle', 'starts idle');
  for (const s of S.STATES) eq(C.setState(s), true, `state ${s} is accepted`);
  eq(C.setState('scary'), false, 'any other state is refused');
  eq(C.state().state, 'speaking', 'and the shark keeps its state');
  C.setVoiceLevel(0.7);
  eq(C.state().voice, 0.7, 'the voice level follows speech while speaking');
  C.setState('thinking');
  eq(C.state().voice, 0, 'and drops to 0 when it stops speaking');
  C.setVoiceLevel(1);
  eq(C.state().voice, 0, 'a voice level outside speaking is ignored');
  // State-transition timing: the next frame drawn after setState carries the new state, at once.
  C.setState('listening');
  runFor(40);
  eq(drawn[drawn.length - 1].state, 'listening', 'the next frame after a state change shows the new state (within one frame)');
  assert(drawn[drawn.length - 1].stateFor <= 40, 'and says how long it has been in it');

  eq(C.setFrameRate('60'), true, '60 fps is a setting');
  let before = drawn.length; runFor(1000);
  assert(drawn.length - before >= 58, `60 fps draws about every frame (${drawn.length - before})`);
  eq(C.setFrameRate('7'), false, 'an unknown frame rate is refused');
  C.setFrameRate('30');

  C.pause();
  before = drawn.length; runFor(500);
  eq(drawn.length - before, 0, 'paused: nothing is drawn');
  eq(C.state().running, false, 'and no frame is waiting');
  C.resume();
  before = drawn.length; runFor(500);
  assert(drawn.length - before >= 14, 'resumed: drawing again');

  env.hidden = true; C.visibilityChanged();
  before = drawn.length; runFor(500);
  eq(drawn.length - before, 0, 'hidden: nothing is drawn');
  eq(C.state().running, false, 'hidden: the clock is stopped');
  env.hidden = false; C.visibilityChanged();
  runFor(100);

  env.reduced = true;
  before = drawn.length; runFor(500);
  eq(drawn.length - before, 1, 'reduced motion: one still frame, then the clock stops');
  eq(drawn[drawn.length - 1].motion, false, 'drawn without motion (it holds still and keeps its glow)');
  C.setState('speaking');
  runFor(100);
  eq(drawn.length - before, 2, 'reduced motion: a state change draws one new still frame');
  assert(clockLogs.length === 2, 'refused states and frame rates are logged');

  process.stdout.write('\na frame that throws stops the clock and is reported\n');
  {
    let q = [];
    const errs = [];
    const C2 = S.createSharkClock({
      draw: () => { throw new Error('shader'); }, now: () => 0,
      requestFrame: (cb) => { q.push(cb); return q.length; }, cancelFrame: () => {}, onError: (k) => errs.push(k),
    });
    C2.start();
    const f = q.shift(); f();
    eq(errs, ['draw-failed'], 'onError gets draw-failed');
    eq([C2.state().running, C2.state().failed, q.length], [false, true, 0], 'and the clock stops, with no frame waiting');
    C2.resume();
    eq(q.length, 0, 'it stays stopped (no silent retry loop)');
    const C3 = S.createSharkClock({ draw: () => {}, requestFrame: () => 1, cancelFrame: () => {}, onError: (k) => errs.push(k) });
    C3.fail('webgl-context-lost');
    eq(errs[1], 'webgl-context-lost', 'a lost GPU context is reported the same way');
  }

  let threw = '';
  try { S.createSharkClock({}); } catch (e) { threw = e.message; }
  eq(threw, 'shark-clock: deps-missing', 'no renderer hooks: refuses to start');

  process.stdout.write('shark-shape: a click on the shark\'s body is a tap (it opens the star map, S98); a drag, a double-click and empty water do not\n');
  {
    assert(typeof S.createSharkTap === 'function', 'createSharkTap exists');
    if (typeof S.createSharkTap === 'function') {
      let t = 0;
      const timers = new Map();
      let nextId = 1;
      const run = () => { const fns = [...timers.values()]; timers.clear(); for (const fn of fns) fn(); };
      const taps = [];
      const body = (x, y) => x >= 100 && x <= 200 && y >= 100 && y <= 150; // where the shark is
      const tap = S.createSharkTap({ hit: body, onTap: (e) => taps.push(e), now: () => t,
        setTimer: (fn) => { const id = nextId++; timers.set(id, fn); return id; }, clearTimer: (id) => timers.delete(id) });
      const ev = (x, y, over) => Object.assign({ button: 0, clientX: x, clientY: y, isTrusted: true }, over || {});
      const click = (x, y, over) => { tap.down(ev(x, y, over)); t += 80; tap.up(ev(x, y, over)); return tap.click(Object.assign(ev(x, y, over), { type: 'click' })); };
      click(150, 120); run();
      eq(taps.length, 1, 'a click on the body opens it');
      eq(taps[0] && taps[0].type, 'click', 'it hands on the click event itself (the stage\'s isBlueClick wants type "click")');
      t += 1000; click(20, 20); run();
      eq(taps.length, 1, 'a click on empty water does not');
      t += 1000; tap.down(ev(150, 120)); t += 200; tap.up(ev(190, 140)); tap.click(ev(190, 140)); run();
      eq(taps.length, 1, 'a drag that turns the shark does not');
      t += 1000; tap.down(ev(150, 120)); t += 900; tap.up(ev(150, 120)); tap.click(ev(150, 120)); run();
      t += 1000; tap.down(ev(150, 120)); t += 50; tap.move(ev(190, 140)); t += 50; tap.move(ev(152, 121)); t += 50; tap.up(ev(152, 121)); tap.click(ev(152, 121)); run();
      eq(taps.length, 1, 'an out-and-back drag (past the slop, back near the start) does not open it');
      eq(taps.length, 1, 'a long press does not');
      t += 1000; click(150, 120, { isTrusted: false }); run();
      eq(taps.length, 1, 'a click from code (not isTrusted) does not');
      t += 1000; click(150, 120); t += 60; tap.down(ev(150, 120)); t += 60; tap.up(ev(150, 120)); tap.click(ev(150, 120)); tap.dblclick(); run();
      eq(taps.length, 1, 'a double-click (which resets the view) does not');
      t += 1000; click(150, 120, { button: 2 }); run();
      eq(taps.length, 1, 'a right-click does not');
      t += 1000; tap.down(ev(150, 120)); tap.cancelPress(); tap.up(ev(150, 120)); tap.click(ev(150, 120)); run();
      eq(taps.length, 1, 'a cancelled pointer does not');
      eq([tap.over(150, 120), tap.over(20, 20)], [true, false], 'over() says when the pointer is on the shark (the hand cursor)');
      const said = [];
      const broken = S.createSharkTap({ hit: () => { throw new Error('raycast broke'); }, onTap: () => taps.push('x'), log: (l) => said.push(l), now: () => t,
        setTimer: (fn) => { const id = nextId++; timers.set(id, fn); return id; }, clearTimer: (id) => timers.delete(id) });
      t += 1000; broken.down(ev(150, 120)); t += 50; broken.up(ev(150, 120)); broken.click(ev(150, 120)); broken.over(150, 120); run();
      assert(taps.length === 1 && said.length === 1 && /click test on the shark failed \(raycast broke\)/.test(said[0]), 'a hit test that throws opens nothing and says so once in Logs');
      let threw = '';
      try { S.createSharkTap({}); } catch (e) { threw = e.kind; }
      eq(threw, 'deps-missing', 'no hit test: refuses to start');
    }
    const R = fs.readFileSync(path.join(__dirname, 'shark-renderer.js'), 'utf8');
    assert(/createSharkTap\(\{\s*hit: onShark, onTap: \(e\) => d\.onSharkClick\(e\)/.test(R), 'the renderer wires the tap to its raycast hit test and onSharkClick');
    assert(/canvas\.addEventListener\('pointerup', e => tap\.up\(e\)\)/.test(R) && /tap\.move\(e\)/.test(R) && /canvas\.addEventListener\('click', e => tap\.click\(e\)\)/.test(R) && /canvas\.addEventListener\('dblclick', \(\) => tap\.dblclick\(\)\)/.test(R), 'it hears the canvas\'s release, click and double-click');
    assert(/classList\.toggle\('mk-shark-over'/.test(R), 'it shows a hand over the shark');
    const A = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
    assert(/onSharkClick: \(e\) => brainStage\.bodyClicked\(e\)/.test(A), 'app.js hands the click to brain-stage.js\'s bodyClicked (its isBlueClick check; S98: the star map)');
    const css = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
    assert(/\.mk-shark-canvas\.mk-shark-over \{ cursor: pointer; \}/.test(css), 'the hand cursor is in styles.css');
  }

  process.stdout.write('\nshark-shape: the graphics come back after a reset (webglcontextrestored)\n');
  {
    assert(typeof S.createSharkRecovery === 'function', 'createSharkRecovery exists');
    if (typeof S.createSharkRecovery === 'function') {
      const starts = [];
      const logs = [];
      const R1 = S.createSharkRecovery({ restart: () => { starts.push('again'); return 'started'; }, log: (l) => logs.push(l) });
      eq(R1.limit, S.SHARK_RESTART_LIMIT, 'the default limit is SHARK_RESTART_LIMIT');
      eq(S.SHARK_RESTART_LIMIT, 3, 'three restarts a session at most');
      const answers = [R1.restored(), R1.restored(), R1.restored()];
      eq(answers.map((a) => [a.ok, a.restarts]), [[true, 1], [true, 2], [true, 3]], 'each return of the graphics starts the shark again, up to the limit');
      eq(starts.length, 3, 'restart ran three times');
      const fourth = R1.restored();
      eq([fourth.ok, fourth.reason, fourth.restarts], [false, 'restart-limit', 3], 'a fourth return is refused with its reason');
      eq(starts.length, 3, 'and the shark is not started a fourth time (no loop)');
      assert(logs.length === 4 && /started again \(1 of 3\)/.test(logs[0]) && /REFUSED/.test(logs[3]) && /until Mako restarts/.test(logs[3]), 'every restart and the refusal are logged');
      const R2 = S.createSharkRecovery({ restart: () => { throw new Error('boom'); }, log: (l) => logs.push(l) });
      const bad = R2.restored();
      eq([bad.ok, bad.reason], [false, 'restart-failed'], 'a restart that throws is reported, not swallowed');
      assert(/REFUSED/.test(logs[logs.length - 1]) && !/boom/.test(logs[logs.length - 1]), 'and logged without the exception text');
      const R3 = S.createSharkRecovery({ restart: () => 'failed', log: (l) => logs.push(l) });
      const failedStart = R3.restored();
      eq([failedStart.ok, failedStart.reason], [false, 'restart-failed'], 'a new renderer that did not start (startShark answers failed) is restart-failed, never "started again"');
      assert(/REFUSED: .*did not start again/.test(logs[logs.length - 1]) && !/started again \(/.test(logs[logs.length - 1]), 'and the log says so');
      const R4 = S.createSharkRecovery({ restart: () => 'waiting', log: (l) => logs.push(l) });
      const later = R4.restored();
      eq([later.ok, later.how], [true, 'waiting'], 'a restart put off until the brain tab shows answers waiting');
      assert(/starts again when the brain tab shows \(1 of 3\)/.test(logs[logs.length - 1]), 'and is logged as waiting, not as drawing');
      eq([S.createSharkRecovery({ restart: () => undefined }).restored().ok], [false], 'a restart that answers nothing counts as failed');
      let threw2 = '';
      try { S.createSharkRecovery({}); } catch (e) { threw2 = e.message; }
      eq(threw2, 'shark-recovery: deps-missing', 'no restart hook: refuses to start');
      eq(S.createSharkRecovery({ restart: () => {}, limit: 1 }).limit, 1, 'a test may set a smaller limit');
    }
    const R = fs.readFileSync(path.join(__dirname, 'shark-renderer.js'), 'utf8');
    assert(/canvas\.addEventListener\('webglcontextrestored', \(\) => \{ if \(typeof d\.onRestored === 'function'\) d\.onRestored\(\); \}\)/.test(R), 'the renderer reports the graphics coming back through onRestored');
    // Windows checks app.js out with CRLF endings; the multi-line checks below read LF.
    const A = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
    const start = A.indexOf('function startShark(');
    const body = A.slice(start, A.indexOf('\nfunction ', start + 10));
    assert(/onRestored: \(\) => \{ if \(mine !== null && sharkRenderer === mine\) sharkRestored\(shape\); \}/.test(body), 'startShark hands the return of the graphics to sharkRestored, only from the renderer now drawing');
    assert(/onError: \(kind\) => \{ if \(mine !== null && sharkRenderer !== mine\) return;/.test(body) && /mine = sharkRenderer;/.test(body), 'an error from a renderer a restart let go is ignored, so it can\'t stop the new shark');
    assert(/createSharkRecovery\(/.test(A) && /return startShark\(shape, \{ restarted: true \}\)/.test(A), 'sharkRestored starts it again through startShark and passes on its answer');
    assert(/if \(brainTabShowing\(\)\) return begin\(\) \? 'started' : 'failed';/.test(body) && /return 'waiting';/.test(body) && /return false;\n    \}\n    mine = sharkRenderer;/.test(body), 'startShark answers started, failed (the renderer refused) or waiting');
    const sr = A.slice(A.indexOf('function sharkRestored('), A.indexOf('\nfunction startShark('));
    assert(/if \(!r\.ok && brainStage\)/.test(sr) && /stays off until Mako restarts/.test(sr) && /error: true/.test(sr), 'a refused restart shows its reason on the stage in the error colour');
    assert(/if \(o\.restarted\) brainStage\.setShark\(\{ note: 'The shark is drawing again' \}\)/.test(body), 'a restarted shark clears the error note');
    assert(/if \(!sharkWired\)/.test(body), 'the window listeners are added once, not again on each restart');
  }

  process.stdout.write(`\nshark-shape: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})();
