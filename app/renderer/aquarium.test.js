'use strict';
// Run: node app/renderer/aquarium.test.js
//
// S20: the pure parts of the aquarium (aquarium.js) and of the engine forked from Pixel Agents
// 1.6.0 (aquarium-engine.js): species from role, state to colour and word, the fish sprites, the
// urgency bands, the forked sprite outline, game loop (capped step, pause, resume, a failed frame
// reported once) and blink clock. The DOM and canvas parts run in a real Electron renderer
// (aquarium-app-integration.test.js).

const A = require('./aquarium.js');
const E = require('./aquarium-engine.js');
const T = require('./ui-tokens.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
function throwsKind(fn, kind, label) {
  try { fn(); assert(false, `${label} (did not throw)`); }
  catch (e) { assert(e && e.kind === kind, `${label} (kind ${e && e.kind})`); }
}

process.stdout.write('\nspecies show the role (brief 6, question 11)\n');
eq(A.SPECIES_IDS, ['builder', 'reviewer', 'scout'], 'three species: builder, reviewer, scout');
eq(A.speciesForRole('builder'), 'builder', 'builder role -> builder');
eq(A.speciesForRole('reviewer'), 'reviewer', 'reviewer role -> reviewer');
for (const r of ['codebase-scout', 'web-scout', 'source-scout', 'video-scout', 'page-reader']) eq(A.speciesForRole(r), 'scout', `${r} -> scout`);
eq(A.speciesForRole(null), 'builder', 'a pane with no role is a builder');
eq(A.speciesForRole('made-up'), 'builder', 'an unknown role is a builder');
eq(A.speciesForRole({}), 'builder', 'a non-string role is a builder');

process.stdout.write('\nstate -> colour token and word (brief 3.1, 3.2)\n');
eq(A.stateStyle('attention').token, 'status-needs', 'needs you is red');
eq(A.stateStyle('attention').word, 'Needs you', 'needs you has its word');
eq(A.stateStyle('failed').token, 'status-needs', 'failed is red too');
eq(A.stateStyle('working').token, 'status-working', 'working is blue');
eq(A.stateStyle('turn ended').token, 'status-ended', 'turn ended is green');
eq(A.stateStyle('idle').token, 'status-idle', 'idle is grey');
eq(A.stateStyle('exited').token, 'status-idle', 'exited is grey');
eq(A.normalizeState('nonsense'), 'unknown', 'an unknown state word is unknown');
eq(A.normalizeState('__proto__'), 'unknown', 'a prototype key is not a state');
eq(A.stateStyle(undefined).word, 'Status unknown', 'no state says so in words');
for (const [state, style] of Object.entries(A.STATE_STYLE)) {
  assert(typeof T.SHARED_TOKENS[style.token] === 'string', `${state}'s token ${style.token} exists in ui-tokens.js`);
  assert(style.word.length > 0, `${state} has a word (never colour alone)`);
}

process.stdout.write('\ncolours\n');
eq(A.mix('#000000', '#ffffff', 0.5), '#808080', 'mix halfway');
eq(A.mix('#6fa8ff', '#6fa8ff', 0.3), '#6fa8ff', 'mix with itself is itself');
throwsKind(() => A.mix('red', '#000000', 0.5), 'bad-colour', 'a non-hex colour is refused');

process.stdout.write('\nthe fish\n');
for (const sp of A.SPECIES_IDS) {
  const f = A.FISH[sp];
  const w = f.rows[0].length;
  assert(f.rows.every((r) => r.length === w), `${sp}: every row is ${w} pixels wide`);
  assert(f.rows.every((r) => /^[.OBDFEP]+$/.test(r)), `${sp}: only known pixel letters`);
  eq(f.rows[f.body[1]][f.body[0]], 'B', `${sp}: its body sample pixel is body colour`);
  const s = A.fishSprite(sp, '#6fa8ff');
  eq(s[f.body[1]][f.body[0]], '#6fa8ff', `${sp}: the sprite's body pixel is the state colour`);
  assert(s.every((row) => row.every((c) => c === '' || /^#[0-9a-f]{6}$/i.test(c))), `${sp}: every pixel is transparent or a hex colour`);
  const flipped = A.fishSprite(sp, '#6fa8ff', { facingRight: true });
  eq(flipped[f.body[1]][w - 1 - f.body[0]], '#6fa8ff', `${sp}: facing right flips it`);
  const shut = A.fishSprite(sp, '#6fa8ff', { eyesShut: true });
  assert(!shut.some((row) => row.includes('#eaf5f3')), `${sp}: a blink closes the eye`);
  assert(s.some((row) => row.includes('#eaf5f3')), `${sp}: the open fish has an eye`);
}
const sizes = A.SPECIES_IDS.map((sp) => A.fishSize(sp));
assert(new Set(sizes.map((z) => `${z.w}x${z.h}`)).size === 3, 'the three species have three different shapes');
const bubble = A.bubbleSprite('#f2606b');
assert(bubble.some((row) => row.includes('#f2606b')), 'the needs-you bubble is drawn in the needs-you red');
assert(bubble.every((row) => row.length === bubble[0].length), 'the bubble is rectangular');

process.stdout.write('\nhigher = more urgent (brief question 2)\n');
const H = 90, FH = 9;
const yNeeds = A.targetY('attention', 0, 1, H, FH);
const yWork = A.targetY('working', 0, 1, H, FH);
const yIdle = A.targetY('idle', 0, 1, H, FH);
assert(yNeeds < yWork && yWork < yIdle, `needs you above working above idle (${yNeeds} < ${yWork} < ${yIdle})`);
assert(A.targetY('failed', 0, 1, H, FH) < yWork, 'failed sits with needs you, above working');
const ys = [0, 1, 2].map((i) => A.targetY('working', i, 3, H, FH));
assert(ys[0] < ys[1] && ys[1] < ys[2], 'fish in one band spread out');
assert([yNeeds, yWork, yIdle, ...ys].every((y) => y >= 1 && y <= H - FH - 4), 'every fish stays inside the tank, above the sand');
eq(A.speedFactor('attention'), 0, 'a needs-you fish stops and waits');
assert(A.speedFactor('working') > A.speedFactor('idle'), 'working fish swim faster than idle ones');
eq(A.zoomFor(1200), 6, 'a wide tank draws at 6x');
eq(A.zoomFor(745), 5, 'a middling tank draws at 5x');
eq(A.zoomFor(600), 4, 'a narrow tank draws at 4x');

process.stdout.write('\nengine (forked from Pixel Agents 1.6.0)\n');
const spr = [['', '#111111'], ['#222222', '']];
const out = E.getOutlineSprite(spr, '#9fe6ff');
eq([out.length, out[0].length], [4, 4], 'the outline is 2 px larger each way');
eq(out[1][2], '', 'the outline leaves the sprite\'s own pixels empty');
eq(out[0][2], '#9fe6ff', 'the outline marks the pixel above an opaque one');
assert(E.getOutlineSprite(spr, '#9fe6ff') === out, 'the outline is cached per sprite and colour');
assert(E.getOutlineSprite(spr, '#ffffff') !== out, 'another colour gets its own outline');

// A fake canvas that records draws.
function fakeCtx() { return { imageSmoothingEnabled: true, rects: 0, fillRect() { this.rects++; } }; }
const fakeDoc = { created: 0, createElement() { this.created++; const ctx = fakeCtx(); return { width: 0, height: 0, getContext: () => ctx, ctx }; } };
const c1 = E.getCachedSprite(fakeDoc, spr, 3);
eq([c1.width, c1.height], [6, 6], 'a cached sprite is drawn at the zoom');
eq(c1.ctx.rects, 2, 'only opaque pixels are drawn');
assert(E.getCachedSprite(fakeDoc, spr, 3) === c1 && fakeDoc.created === 1, 'the same sprite at the same zoom is drawn once');
throwsKind(() => E.getCachedSprite({ createElement: () => ({ getContext: () => null }) }, [['#000000']], 9), 'no-2d-context', 'no 2D context is refused');

// The game loop with hand-driven frames.
const queue = [];
const frames = { request: (cb) => { queue.push(cb); return queue.length; }, cancel: () => { queue.length = 0; } };
const dts = [];
let renders = 0;
const canvas = { getContext: () => fakeCtx() };
const loop = E.startGameLoop(canvas, { update: (dt) => dts.push(dt), render: () => { renders++; } }, frames);
const tick = (time) => { const cb = queue.shift(); if (cb) cb(time); };
tick(1000); tick(1016); tick(5000);
eq(dts[0], 0, 'the first frame advances nothing');
assert(Math.abs(dts[1] - 0.016) < 1e-9, 'a normal frame advances by its time');
eq(dts[2], E.MAX_DELTA_TIME_SEC, 'a long gap is capped');
eq(loop.state().frames, 3, 'three frames drawn');
loop.pause();
eq(queue.length, 0, 'pause cancels the next frame');
tick(6000);
eq(renders, 3, 'nothing draws while paused');
loop.resume();
tick(9000);
eq(dts[3], 0, 'the first frame after a resume advances nothing');
loop.redraw();
eq(renders, 5, 'redraw draws once without advancing');
loop.stop();
eq(loop.state().stopped, true, 'stop stops');

const errs = [];
const q2 = [];
const bad = E.startGameLoop(canvas, { update: () => { const e = new Error('x'); e.kind = 'boom'; throw e; }, render: () => {}, onError: (k) => errs.push(k) },
  { request: (cb) => { q2.push(cb); return 1; }, cancel: () => {} });
q2.shift()(10);
eq(errs, ['boom'], 'a failed frame is reported once with its kind');
eq(q2.length, 0, 'and the loop stops instead of spinning');
eq(bad.state().stopped, true, 'the failed loop says it stopped');
throwsKind(() => E.startGameLoop({ getContext: () => null }, { update() {}, render() {} }, frames), 'no-2d-context', 'a canvas with no 2D context is refused');

// Blink: seeded, so the clock is checked, not the randomness.
let seed = 1;
const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
for (let i = 0; i < 50; i++) {
  const g = E.blinkGap(false, rand);
  if (g < E.BLINK_GAP_MIN_SEC || g > E.BLINK_GAP_MAX_SEC) { assert(false, `blink gap ${g} out of range`); break; }
}
assert(true, 'blink gaps stay between the floor and the cap');
assert(E.blinkGap(true, () => 0.5) > E.blinkGap(false, () => 0.5), 'a working fish blinks less often');
const b = { blinkIn: 0.05, blinkShut: 0 };
eq(E.tickBlink(b, 0.01, false, rand), false, 'eyes open before the blink is due');
eq(E.tickBlink(b, 0.1, false, rand), true, 'eyes shut once it is due');
let open = false;
for (let i = 0; i < 40 && !open; i++) open = !E.tickBlink(b, 0.01, false, rand);
eq(open, true, 'and open again after a short shut');

process.stdout.write('\nthe aquarium knows every pane-status state (pane-status-protocol.js)\n');
const { STATES } = require('../pane-status/pane-status-protocol.js');
for (const st of STATES) assert(Object.prototype.hasOwnProperty.call(A.STATE_STYLE, st), `the protocol's state "${st}" has its own colour and word`);
for (const st of Object.keys(A.STATE_STYLE)) assert(STATES.includes(st), `"${st}" is a state the protocol sends`);

// ---- createAquarium with a small fake DOM: refusals, the broken-canvas path, guards ----
function fakeEl(tag) {
  const el = {
    tagName: tag, children: [], attrs: {}, listeners: {}, style: {}, hidden: false, className: '', _text: '',
    parentNode: null, width: 0, height: 0, clientWidth: 800,
    get firstChild() { return this.children[0] || null; },
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
    set textContent(v) { this._text = String(v); this.children = []; },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    classList: { _s: new Set(), toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    getContext: () => fakeCtx(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 360 }),
  };
  return el;
}
const domDoc = { createElement: (tag) => fakeEl(tag) };
function find(el, pred) { if (pred(el)) return el; for (const c of el.children) { const f = find(c, pred); if (f) return f; } return null; }
function findAll(el, pred, out = []) { if (pred(el)) out.push(el); for (const c of el.children) findAll(c, pred, out); return out; }
const byId = (root, id) => find(root, (e) => e.attrs.id === id);
const noFrames = { request: () => 1, cancel: () => {} };
function make(overrides) {
  const host = fakeEl('div');
  const logs = [];
  const opened = [];
  const deps = Object.assign({
    doc: domDoc, host, engine: E, tokens: T, log: (l) => logs.push(l), onOpenPane: (id) => opened.push(id), frames: noFrames, rand: () => 0.5,
  }, overrides || {});
  return { aq: A.createAquarium(deps), host, logs, opened };
}

process.stdout.write('\ncreateAquarium refuses what it needs\n');
throwsKind(() => A.createAquarium({ engine: E, tokens: T, onOpenPane() {} }), 'host-missing', 'no host is refused');
throwsKind(() => A.createAquarium({ doc: domDoc, host: fakeEl('div'), tokens: T, onOpenPane() {} }), 'engine-missing', 'no engine is refused');
throwsKind(() => A.createAquarium({ doc: domDoc, host: fakeEl('div'), engine: E, onOpenPane() {} }), 'tokens-missing', 'no tokens are refused');
throwsKind(() => A.createAquarium({ doc: domDoc, host: fakeEl('div'), engine: E, tokens: T }), 'open-pane-missing', 'no open-pane handler is refused');

process.stdout.write('\na tank that cannot draw still lists and opens the crew\n');
{
  const badEngine = Object.assign({}, E, { startGameLoop: () => { const e = new Error('x'); e.kind = 'no-2d-context'; throw e; } });
  const { aq, host, logs, opened } = make({ engine: badEngine });
  eq(aq.state().broken, 'no-2d-context', 'the refusal is kept with its kind');
  assert(/can't draw here \(no-2d-context\)/.test(byId(host, 'makoTankNote').textContent), 'the tank says it can\'t draw, with the reason');
  assert(logs.some((l) => /REFUSED: the tank stopped drawing \(no-2d-context\)/.test(l)), 'and the log says so');
  aq.update([{ id: 'pty1', title: 'One', role: 'reviewer', status: 'working' }]);
  const rows = findAll(host, (e) => e.className === 'mk-aq-row');
  eq(rows.length, 1, 'the crew list is still built');
  rows[0].listeners.click[0]();
  eq(opened, ['pty1'], 'and a row still opens its pane');
  aq.setShown(true); aq.setShown(false);
  assert(true, 'showing and hiding a broken tank does not throw');
}

process.stdout.write('\na frame or redraw that fails is shown, not thrown\n');
{
  const { aq, host, logs } = make();
  aq.update([{ id: 'pty1', title: 'One', status: 'working' }]);
  // Break drawing: a sprite cache that throws.
  E.getCachedSprite = ((orig) => { const f = () => { const e = new Error('x'); e.kind = 'no-2d-context'; throw e; }; f.orig = orig; return f; })(E.getCachedSprite);
  try { aq.setShown(true); assert(true, 'setShown does not throw when the draw fails'); }
  catch { assert(false, 'setShown does not throw when the draw fails'); }
  E.getCachedSprite = E.getCachedSprite.orig;
  eq(aq.state().broken, 'no-2d-context', 'the redraw failure is kept');
  assert(/can't draw here/.test(byId(host, 'makoTankNote').textContent), 'and shown in the tank\'s note');
  assert(logs.some((l) => /REFUSED/.test(l)), 'and logged');
}

process.stdout.write('\nopening a pane that is gone says so\n');
{
  const { aq, host, logs } = make({ onOpenPane: () => { const e = new Error('x'); e.kind = 'pane-closed'; throw e; } });
  aq.update([{ id: 'pty1', title: 'One', status: 'idle' }]);
  findAll(host, (e) => e.className === 'mk-aq-row')[0].listeners.click[0]();
  assert(/could not be opened \(pane-closed\)/.test(byId(host, 'makoTankNote').textContent), 'the tank\'s note names the reason');
  assert(logs.some((l) => /REFUSED: could not open pane pty1 \(pane-closed\)/.test(l)), 'and the log says so');
}

process.stdout.write('\nupdate guards\n');
{
  const { aq, host, logs } = make();
  aq.update([null, { id: '' }, { id: 7 }, { id: 'a', title: 'x'.repeat(200), repo: 'r'.repeat(200), status: 'working' }, { id: 'a', title: 'dup' }]);
  const cs = aq.creatures();
  eq(cs.length, 1, 'bad and duplicate ids get no creature');
  eq(aq.creatureFor('a').agentId, 'a', 'the agentId is stored');
  const row = find(host, (e) => e.className === 'mk-aq-row');
  eq(find(row, (e) => e.className === 'mk-aq-task').textContent.length, 80, 'a long title is cut to 80 characters');
  eq(find(row, (e) => e.className === 'mk-aq-repo mk-meta').textContent.length, 60, 'a long repo is cut to 60 characters');
  const many = Array.from({ length: A.MAX_CREATURES + 3 }, (_, i) => ({ id: `p${i}`, status: 'idle' }));
  aq.update(many);
  eq(aq.state().count, A.MAX_CREATURES, `at most ${A.MAX_CREATURES} creatures`);
  assert(/3 more panes than the tank holds/.test(byId(host, 'makoTankNote').textContent), 'the panes past the cap are named in the tank\'s note');
  eq(logs.filter((l) => /too-many-panes/.test(l)).length, 1, 'and logged once');
  aq.update(many);
  eq(logs.filter((l) => /too-many-panes/.test(l)).length, 1, 'not again on the next update');
  aq.update(many.slice(0, 2));
  eq(byId(host, 'makoTankNote').textContent, '', 'the note clears once the panes fit');
  aq.setTankName('Repo');
  eq(byId(host, 'makoTankTitle').textContent, 'Tank · Repo', 'the tank is named after the repo');
  aq.setTankName('');
  eq(byId(host, 'makoTankTitle').textContent, 'Tank', 'and just "Tank" with no repo');
}

process.stdout.write('\nan unknown creature is not an idle one (Blue, step 55)\n');
{
  const grey = T.SHARED_TOKENS['status-idle'];
  eq(A.stateStyle('unknown').hollow, true, 'unknown has its own look: a hollow fish');
  for (const st of ['attention', 'failed', 'working', 'turn ended', 'idle', 'exited']) {
    eq(!!A.stateStyle(st).hollow, false, `${st} is a filled fish`);
  }
  for (const sp of A.SPECIES_IDS) {
    const f = A.FISH[sp];
    const hs = A.fishSprite(sp, grey, { hollow: true });
    eq(hs[f.body[1]][f.body[0]], '', `${sp}: a hollow fish's body pixel is open water, not grey`);
    assert(hs.some((row) => row.includes(grey)), `${sp}: a hollow fish's outline is drawn`);
    assert(hs.some((row) => row.includes('#eaf5f3')), `${sp}: a hollow fish still has its eye`);
    eq(hs.length, f.rows.length, `${sp}: a hollow fish has the same shape`);
  }
  const q = A.questionSprite(grey);
  assert(q.some((row) => row.includes(grey)), 'the "?" bubble draws its mark');
  assert(q.every((row) => row.length === q[0].length), 'the "?" bubble is rectangular');
  assert(JSON.stringify(q) !== JSON.stringify(A.bubbleSprite(grey)), 'the "?" bubble is not the needs-you bubble');

  process.stdout.write('\nthe crew row says why a pane shows no status\n');
  const W = (reason, setup) => A.creatureWord('unknown', reason, setup);
  eq(W('not-installed', 'ready'), 'Status off', 'not installed -> "Status off"');
  eq(W('hook-removed', 'disabled'), 'Status off', 'hooks removed -> "Status off"');
  eq(W(null, 'disabled'), 'Status off', 'no view while setup is off -> "Status off"');
  eq(W('no-signal', 'ready'), 'No signal yet', 'no-signal -> "No signal yet"');
  eq(W('stale', 'ready'), 'No signal for 2 min', 'stale -> "No signal for 2 min"');
  eq(W('not-enrolled', 'ready'), 'Opened before status was on; reopen the pane', 'not enrolled, status now on -> reopen the pane');
  eq(W('not-enrolled', 'disabled'), 'Status off', 'not enrolled while status is still off -> "Status off"');
  eq(W('not-enrolled', null), 'Status off', 'not enrolled before the setup state is known -> "Status off"');
  eq(W('version-mismatch', 'version-mismatch'), 'Claude version not supported', 'version mismatch says so');
  eq(W('reconciliation-required', 'reconciliation-required'), 'Status needs attention', 'reconciliation required says so');
  eq(W(null, 'ready'), 'Status unknown', 'no reason while status is on -> "Status unknown"');
  eq(W(null, 'dev-instance'), 'Status off', 'the dev copy: no reason -> "Status off"');
  for (const st of ['version-mismatch', 'locked', 'other-installation', 'malformed', 'reconciliation-required']) {
    eq(W(null, st), 'Status not working', `setup ${st}, no reason -> "Status not working" (as the tank's note says)`);
    eq(W('not-enrolled', st), 'Status not working', `setup ${st}, a refused pane -> "Status not working", not "off"`);
  }
  eq(W(null, 'in-flight'), 'Status unknown', 'while setting up: "Status unknown"');
  eq(W('not-enrolled', 'in-flight'), 'Status off', 'a pane refused before setup finished: "Status off" until status is on');
  eq(W(null, null), 'Status unknown', 'no reason and no setup state -> "Status unknown"');
  eq(W('made-up', 'ready'), 'Status unknown', 'an unrecognised reason -> "Status unknown"');
  eq(W('__proto__', 'ready'), 'Status unknown', 'a prototype key is not a reason');
  for (const reason of Object.values(require('../pane-status/pane-status-freshness.js').UNKNOWN_REASON)) {
    assert(Object.prototype.hasOwnProperty.call(A.UNKNOWN_WORD, reason), `main's unknown reason "${reason}" has a crew word`);
  }
  eq(A.creatureWord('working', 'stale', 'disabled'), 'Working', 'a reason only explains an unknown state');
  eq(A.creatureWord('attention', null, null), 'Needs you', 'a real state keeps its own word');

  process.stdout.write('\nthe tank says when Claude status is off, and where to turn it on\n');
  eq(A.statusNote('ready'), '', 'status on: no note');
  eq(A.statusNote(null), '', 'setup state not known yet: no note');
  eq(A.statusNote('in-flight'), '', 'while setting up: no note');
  assert(/Claude status is off/.test(A.statusNote('disabled')), 'status off: the note says so');
  assert(/Terminals toolbar/.test(A.statusNote('disabled')) && /Set up/.test(A.statusNote('disabled')), 'and where to turn it on');
  assert(/open fresh panes/.test(A.statusNote('disabled')), 'and that panes opened before need reopening');
  for (const st of ['version-mismatch', 'locked', 'other-installation', 'malformed', 'reconciliation-required', 'made-up']) {
    assert(/Claude status isn't working/.test(A.statusNote(st)) && /Terminals toolbar/.test(A.statusNote(st)), `${st}: the note says status isn't working and where to look`);
  }
  assert(!/made-up/.test(A.statusNote('made-up')), 'an unrecognised setup state is not echoed');
  assert(/dev copy/.test(A.statusNote('dev-instance')), 'the dev copy says it shows no status');
}

process.stdout.write('\nthe tank shows an unknown pane in its own look, with its reason\n');
{
  const grey = T.SHARED_TOKENS['status-idle'];
  const { aq, host } = make();
  const rowsOf = () => findAll(host, (e) => e.className === 'mk-aq-row');
  const row = (id) => rowsOf().find((r) => r.attrs['data-agent-id'] === id);
  const word = (id) => find(row(id), (e) => e.className === 'mk-aq-state').textContent;
  const note = () => byId(host, 'makoTankNote');
  aq.update([
    { id: 'p1', title: 'One', status: 'unknown', reason: 'no-signal' },
    { id: 'p2', title: 'Two', status: 'idle' },
    { id: 'p3', title: 'Three', status: 'unknown', reason: 'stale' },
    { id: 'p4', title: 'Four', status: 'unknown', reason: 'not-enrolled' },
  ]);
  eq(row('p1').attrs['data-state'], 'unknown', 'the unknown row carries data-state="unknown"');
  eq(word('p1'), 'No signal yet', 'its crew word gives the reason');
  eq(word('p2'), 'Idle', 'an idle row says Idle');
  eq(word('p3'), 'No signal for 2 min', 'a stale row says so');
  const cs = Object.fromEntries(aq.creatures().map((c) => [c.agentId, c]));
  eq([cs.p1.hollow, cs.p2.hollow], [true, false], 'the unknown creature is hollow, the idle one is not');
  eq(cs.p1.reason, 'no-signal', 'the creature keeps its reason');
  const dot = (id) => find(row(id), (e) => e.className === 'mk-aq-dot');
  eq(dot('p1').style.background, 'transparent', 'the unknown row\'s dot is a hollow ring');
  assert(String(dot('p1').style.boxShadow).includes(grey), 'drawn as a ring');
  eq(dot('p2').style.background, grey, 'the idle row\'s dot is filled grey');
  eq(note().textContent, '', 'with status not known yet, no note');

  aq.setStatusSetup('disabled');
  assert(/Claude status is off/.test(note().textContent), 'status off: the tank\'s note says so');
  eq(note().classList.contains('mk-aq-note-error'), true, 'and stands out');
  eq(word('p4'), 'Status off', 'a pane refused enrollment says "Status off" while status is off');
  aq.setStatusSetup('ready');
  eq(note().textContent, '', 'status on: the note clears');
  eq(word('p4'), 'Opened before status was on; reopen the pane', 'and that pane now says to reopen it');
  aq.setStatusSetup({ state: 'disabled' });
  eq(note().textContent, '', 'a setup value that is not a word is ignored (treated as not known)');

  aq.update([{ id: 'p1', title: 'One', status: 'unknown', reason: 'stale' }]);
  eq(word('p1'), 'No signal for 2 min', 'a new reason with the same state updates the word');
  aq.update([{ id: 'p1', title: 'One', status: 'attention', reason: 'stale' }]);
  eq(aq.creatures()[0].hollow, false, 'a real state fills the fish again');
  eq(aq.creatures()[0].reason, null, 'and a reason is only kept for unknown');

  aq.setStatusSetup('disabled');
  aq.update([]);
  assert(/Claude status is off/.test(note().textContent), 'with no panes and status off, the note says status is off');
}

process.stdout.write('\na needs-you creature stays red past 2 minutes (fake clock, registry to tank)\n');
{
  const crypto = require('crypto');
  const { createPaneStatusRegistry } = require('../pane-status/pane-status-registry.js');
  let clock = 1000;
  const reg = createPaneStatusRegistry({ now: () => clock, randomToken: () => crypto.randomBytes(32).toString('hex'), crypto, isVersionSupported: () => true });
  reg.setOverrideReason(null);
  const a = reg.enroll('pty1');
  const b = reg.enroll('pty2');
  reg.applyMessage({ e: 'Notification', t: a.token });
  reg.applyMessage({ e: 'PreToolUse', t: b.token });
  const { aq } = make();
  const show = () => aq.update(reg.views().map((v) => ({ id: v.paneId, title: v.paneId, status: v.state, reason: v.reason })));
  const of = (id) => aq.creatures().find((c) => c.agentId === id);
  show();
  eq(of('pty1').colour, T.SHARED_TOKENS['status-needs'], 'set-up: the needs-you creature is red');
  clock += 120001;
  show();
  eq([of('pty1').state, of('pty1').colour], ['attention', T.SHARED_TOKENS['status-needs']], 'at 2 minutes and 1 ms it is still red');
  clock += 3600000;
  show();
  eq([of('pty1').state, of('pty1').colour, of('pty1').word], ['attention', T.SHARED_TOKENS['status-needs'], 'Needs you'], 'an hour later it is still red, still "Needs you"');
  eq([of('pty2').state, of('pty2').hollow, of('pty2').word], ['unknown', true, 'No signal for 2 min'], 'a working pane silent for over 2 minutes turns hollow, "No signal for 2 min"');
}

process.stdout.write(`\naquarium: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
