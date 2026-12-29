'use strict';
// Run: node app/renderer/shell-nav.test.js
// S66: the shell's pure parts: layout and tab choice, tab keyboard order, the Ctrl K chord, palette
// ranking, and the one shortcut list. The DOM parts run in a real Electron renderer
// (shell-nav-app-integration.test.js).

const N = require('./shell-nav');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

process.stdout.write('\nthree tabs, in the brief\'s order, and the layout choice\n');
eq(N.TAB_IDS, ['brain', 'control', 'aquarium'], 'tabs are brain, control room, aquarium');
eq(N.normalizeLayout('old'), { layout: 'old', fellBack: false }, 'old layout kept');
eq(N.normalizeLayout('tabs'), { layout: 'tabs', fellBack: false }, 'tab layout kept');
eq(N.normalizeLayout(undefined), { layout: 'tabs', fellBack: false }, 'no stored layout: the three-tab layout, silently (first run)');
eq(N.normalizeLayout('classic'), { layout: 'tabs', fellBack: true }, 'an unknown stored layout falls back and says so');
eq(N.normalizeTab('aquarium'), { tab: 'aquarium', fellBack: false }, 'a remembered tab is kept');
eq(N.normalizeTab(undefined), { tab: 'control', fellBack: false }, 'first run opens the control room');
eq(N.normalizeTab('board'), { tab: 'control', fellBack: true }, 'an unknown stored tab falls back and says so');

process.stdout.write('\n#728: the aquarium tab is hidden unless settings.json asks for it by hand\n');
const ids = (settings) => N.shownTabs(settings).map((t) => t.id);
eq(N.PARKED_TABS, ['aquarium'], 'the aquarium is the one parked tab (D-163)');
eq(ids({}), ['brain', 'control'], 'by default only the brain tab and the control room show');
eq(ids(undefined), ['brain', 'control'], 'no settings at all: the same two tabs');
eq(ids({ uiShowAquarium: true }), ['brain', 'control', 'aquarium'], 'a hand-set "uiShowAquarium": true brings the aquarium back, last');
for (const v of ['true', 1, 'yes', {}, null, false]) {
  eq(ids({ uiShowAquarium: v }), ['brain', 'control'], `only the literal true shows it (${JSON.stringify(v)} does not)`);
}
eq(N.normalizeTab('aquarium', ids({})), { tab: 'control', fellBack: true }, 'a remembered aquarium tab opens the control room while it is hidden');
eq(N.normalizeTab('aquarium', ids({ uiShowAquarium: true })), { tab: 'aquarium', fellBack: false }, 'and is kept while it shows');
eq(N.normalizeTab('brain', ids({})), { tab: 'brain', fellBack: false }, 'a remembered brain tab is kept');
{
  // The app never writes the key: main's save-settings refuses any key not in SETTING_KEYS.
  const mainSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
  const keys = /const SETTING_KEYS = new Set\(\[([\s\S]*?)\]\)/.exec(mainSrc);
  assert(!!keys && /'uiTab'/.test(keys[1]) && !/uiShowAquarium/.test(keys[1]), 'main\'s SETTING_KEYS holds uiTab but not uiShowAquarium, so only a hand edit of settings.json shows the aquarium');
}

process.stdout.write('\nquiet hours and Pause all state\n');
eq(N.normalizeSince(null), { since: null, fellBack: false }, 'off is null');
eq(N.normalizeSince(undefined), { since: null, fellBack: false }, 'never set is off, silently');
eq(N.normalizeSince('2026-11-24T19:05:00.000Z'), { since: '2026-11-24T19:05:00.000Z', fellBack: false }, 'an ISO time is kept');
eq(N.normalizeSince('yesterday'), { since: null, fellBack: true }, 'anything else is off and reported');
eq(N.normalizeSince('2026-13-45T99:99Z'), { since: null, fellBack: true }, 'an impossible time is off and reported');
eq(N.normalizeSince(1732475100000), { since: null, fellBack: true }, 'a number is off and reported');
assert(/^Quiet hours since .+\. Agents keep working\.$/.test(N.quietBannerText('2026-11-24T19:05:00.000Z')), 'the quiet banner says since when, and that agents keep working');
assert(/^Paused since .+\.$/.test(N.pausedBannerText('2026-11-24T19:05:00.000Z')), 'the paused banner says since when');

process.stdout.write('\n#834: Pause all and Resume all act only on Blue\'s own click\n');
eq([N.isBlueClick({ isTrusted: true, type: 'click' }), N.isBlueClick({ isTrusted: false, type: 'click' }), N.isBlueClick({ isTrusted: true }), N.isBlueClick({ isTrusted: true, type: 'keydown' }), N.isBlueClick(undefined), N.isBlueClick(null), N.isBlueClick({ isTrusted: 'true', type: 'click' })], [true, false, false, false, false, false, false], 'a real click counts; synthetic, typeless, other-type, missing and look-alike events do not');
{
  const src = require('fs').readFileSync(require('path').join(__dirname, 'shell-nav.js'), 'utf8');
  assert(/pauseButton\.addEventListener\('click', onBlueClick\('Pause all',/.test(src), 'the Pause all button goes through the real-click check');
  assert(/pausedResume\.addEventListener\('click', onBlueClick\('Resume all',/.test(src), 'the banner\'s Resume all goes through it too');
  eq((src.match(/setPaused\(/g) || []).length, 3, 'setPaused is defined once and called only from those two buttons (the API export at the return is not a call)');
}

process.stdout.write('\ntab keyboard (WAI-ARIA tabs pattern)\n');
eq(N.nextTabIndex('ArrowRight', 0, 3), 1, 'Right moves on');
eq(N.nextTabIndex('ArrowRight', 2, 3), 0, 'Right wraps to the first');
eq(N.nextTabIndex('ArrowLeft', 0, 3), 2, 'Left wraps to the last');
eq(N.nextTabIndex('Home', 2, 3), 0, 'Home is the first');
eq(N.nextTabIndex('End', 0, 3), 2, 'End is the last');
eq(N.nextTabIndex('Enter', 0, 3), null, 'other keys are not the tablist\'s');

process.stdout.write('\nCtrl K is exactly Ctrl+K\n');
assert(N.isPaletteChord({ ctrlKey: true, key: 'k' }), 'Ctrl+K opens');
assert(N.isPaletteChord({ ctrlKey: true, key: 'K', code: 'KeyK' }), 'Ctrl+K with caps lock opens');
assert(!N.isPaletteChord({ ctrlKey: true, shiftKey: true, key: 'K' }), 'Ctrl+Shift+K is left to the terminal');
assert(!N.isPaletteChord({ ctrlKey: true, altKey: true, key: 'k' }), 'Ctrl+Alt+K is left alone');
assert(!N.isPaletteChord({ ctrlKey: false, key: 'k' }), 'plain k is typing');
assert(!N.isPaletteChord(null), 'no event is not a chord');

process.stdout.write('\nCtrl Space is exactly Ctrl+Space\n');
assert(N.isPushToTalkChord({ ctrlKey: true, code: 'Space', key: ' ' }), 'Ctrl+Space is push to talk');
assert(!N.isPushToTalkChord({ ctrlKey: true, shiftKey: true, code: 'Space', key: ' ' }), 'Ctrl+Shift+Space is not');
assert(!N.isPushToTalkChord({ ctrlKey: false, code: 'Space', key: ' ' }), 'plain Space is typing');
assert(!N.isPushToTalkChord({ ctrlKey: true, code: 'KeyK', key: 'k' }), 'Ctrl+K is not');
assert(N.SHORTCUTS.some((x) => x.keys.startsWith('Ctrl Space')), 'Ctrl Space is in the one shortcut list');
assert(N.SHORTCUTS.some((x) => x.keys.startsWith('Ctrl Space') && /message box if the cursor is in it, otherwise into the last pane/.test(x.action)), 'S81: the shortcut list says where push to talk types');
assert(N.SHORTCUTS.some((x) => x.keys === 'F8' && /needs you/.test(x.action)), 'S19: F8, the needs-you jump key, is in the one shortcut list');
assert(N.SHORTCUTS.some((x) => x.keys === 'F or right-click' && /[Ff]avourite/.test(x.action)), 'S73: the rail\'s favourite key is in the one shortcut list');
assert(N.SHORTCUTS.some((x) => x.keys === 'Alt Up / Alt Down' && /favourite/.test(x.action)), 'S73: moving a favourite is in the one shortcut list');

process.stdout.write('\npush to talk: hold, release, and a release before the microphone opens\n');
function ptt(opts) {
  const o = Object.assign({ recording: false, pressResult: true }, opts || {});
  const log = { presses: 0, notices: [] };
  const m = N.createPushToTalk({
    isRecording: () => o.recording,
    press: () => { log.presses += 1; return o.pressResult; },
    notify: (text) => log.notices.push(text),
  });
  return { m, o, log };
}
const DOWN = { ctrlKey: true, code: 'Space', key: ' ' };
const UP = { code: 'Space', key: ' ' };
{
  const { m, o, log } = ptt();
  assert(m.keydown(DOWN) === true && log.presses === 1, 'press: Dictate pressed once, key consumed');
  assert(m.keydown(Object.assign({ repeat: true }, DOWN)) === true && log.presses === 1, 'key repeat: consumed, not pressed again');
  o.recording = true; m.onSttStatus('recording');
  assert(m.keyup(UP) === true && log.presses === 2, 'release while recording: pressed again to stop');
  assert(m.keyup(UP) === false, 'a second keyup is not ours');
}
{
  const { m, o, log } = ptt();
  m.keydown(DOWN);
  m.keyup({ key: 'Control' });
  assert(log.presses === 1 && m.state().stopWhenStarted === true, 'quick tap: the stop is remembered, not dropped');
  assert(log.notices.length === 1 && /before the microphone opened/.test(log.notices[0]), 'and it says so');
  o.recording = true; m.onSttStatus('recording');
  assert(log.presses === 2 && m.state().stopWhenStarted === false, 'the stop is sent as soon as recording starts');
}
{
  // Ctrl up first: the keyboard repeats a plain Space until Space comes up. Those are this hold's.
  const REPEAT = { code: 'Space', key: ' ', repeat: true };
  const PRESS = { code: 'Space', key: ' ' };
  const { m, o, log } = ptt();
  assert(m.keydown(REPEAT) === false, 'a held Space with no push to talk before it is typing');
  m.keydown(DOWN); o.recording = true; m.onSttStatus('recording');
  m.keyup({ key: 'Control' });
  assert(log.presses === 2 && m.keydown(REPEAT) === true && m.keydown(REPEAT) === true && log.presses === 2, 'Ctrl let go first: the Space repeats are consumed and press nothing');
  assert(m.keydown({ code: 'KeyA', key: 'a' }) === false, 'another key is not');
  m.keyup(UP);
  assert(m.keydown(PRESS) === false && m.keydown(REPEAT) === false, 'after Space comes up, Space is typing again, held or not');
}
{
  const REPEAT = { code: 'Space', key: ' ', repeat: true };
  const { m, o } = ptt();
  m.keydown(DOWN); o.recording = true; m.onSttStatus('recording');
  m.blur();
  assert(m.keydown(REPEAT) === true, 'the window left and came back with Space still down: consumed');
  assert(m.keydown({ code: 'Space', key: ' ' }) === false && m.keydown(REPEAT) === false, 'a new press after a keyup another window got: typed, and so are its repeats');
}
{
  // A slow permission prompt: the stop is kept until the microphone request settles, with no
  // timeout, so the microphone never keeps recording after the keys were let go.
  const { m, o, log } = ptt();
  m.keydown(DOWN); m.keyup(UP);
  assert(m.state().starting === true && m.state().stopWhenStarted === true, 'released during a slow prompt: the stop waits');
  o.recording = true; m.onSttStatus('recording');
  assert(log.presses === 2 && m.state().starting === false, 'and is sent when the microphone finally opens');
  m.onSttStatus('recording');
  assert(log.presses === 2, 'a later recording (a mouse start) is not stopped');
}
{
  // Two taps before the microphone opens: the second reuses the pending start (one press, one
  // microphone request), and the stop is still sent when recording starts.
  const { m, o, log } = ptt();
  m.keydown(DOWN); m.keyup(UP);
  m.keydown(DOWN);
  assert(log.presses === 1 && m.state().starting === true && m.state().stopWhenStarted === false, 'second tap while starting: no second start, held again');
  m.keyup(UP);
  assert(log.presses === 1 && m.state().stopWhenStarted === true, 'released again: the stop waits');
  o.recording = true; m.onSttStatus('recording');
  assert(log.presses === 2 && m.state().starting === false && m.state().stopWhenStarted === false, 'one stop is sent when the microphone opens');
}
{
  // Second press held while the microphone opens: it keeps recording until that release.
  const { m, o, log } = ptt();
  m.keydown(DOWN); m.keyup(UP); m.keydown(DOWN);
  o.recording = true; m.onSttStatus('recording');
  assert(log.presses === 1, 'still held when it opens: not stopped');
  m.keyup(UP);
  assert(log.presses === 2, 'stopped on the release');
}
{
  const { m, log } = ptt();
  m.keydown(DOWN); m.keyup(UP);
  m.onSttStatus('error');
  assert(m.state().stopWhenStarted === false && m.state().starting === false, 'an error clears the pending start');
  m.onSttStatus('recording');
  assert(log.presses === 1, 'and a later recording is not stopped');
}
{
  const { m, log } = ptt({ pressResult: false });
  m.keydown(DOWN); m.keyup(UP);
  assert(m.state().stopWhenStarted === false && log.notices.length === 0, 'a refused press leaves nothing pending');
}
{
  // Dictate refuses (no pane): no pending start, no false "microphone" notice, and a recording
  // Blue then starts with the mouse is not stopped.
  const { m, o, log } = ptt({ pressResult: false });
  m.keydown(DOWN); m.keyup(UP);
  o.recording = true; m.onSttStatus('recording');
  assert(log.presses === 1 && log.notices.length === 0, 'after a refused press, a later mouse start is left alone');
}
{
  const { m, o, log } = ptt({ recording: true });
  m.keydown(DOWN);
  assert(log.presses === 0, 'already recording (mouse): the press does not toggle it off');
  m.blur();
  assert(log.presses === 1, 'leaving the window releases and stops');
  assert(m.keydown({ ctrlKey: true, code: 'KeyK', key: 'k' }) === false, 'other keys are not ours');
}
eq(N.errorKind(Object.assign(new TypeError('secret path C:\\x'), {})), 'TypeError', 'errorKind gives the class, never the message');
eq(N.errorKind(Object.assign(new Error('x'), { code: 'EPERM' })), 'Error EPERM', 'errorKind adds an errno code');
eq(N.errorKind({ name: 'bad name with spaces', code: 'not-errno' }), 'Error', 'errorKind refuses unbounded values');
eq(N.reasonOf(new RangeError('x')), 'unknown-error, RangeError', 'reasonOf keeps the class of an unexpected error');

process.stdout.write('\npalette ranking\n');
const cmds = [
  { label: 'Open Settings', group: 'Mako' },
  { label: 'Go to Brain', group: 'Tabs' },
  { label: 'Repo: settings-sync', group: 'Repos' },
  { label: 'Go to Control room', group: 'Tabs' },
  { label: 'Open Logs', group: 'Control room' },
];
eq(N.rankCommands(cmds, '').map((c) => c.label), cmds.map((c) => c.label), 'an empty query lists everything in order');
eq(N.rankCommands(cmds, 'sett').map((c) => c.label), ['Open Settings', 'Repo: settings-sync'], 'a word start ranks; order kept on ties');
eq(N.rankCommands(cmds, 'go').map((c) => c.label), ['Go to Brain', 'Go to Control room'], 'a label prefix ranks first');
eq(N.rankCommands(cmds, 'control').map((c) => c.label), ['Go to Control room', 'Open Logs'], 'a group match counts after a label match');
eq(N.rankCommands(cmds, 'zzz'), [], 'no match lists nothing');
eq(N.rankCommands(cmds, '  BRAIN ').map((c) => c.label), ['Go to Brain'], 'case and spaces are ignored');

process.stdout.write('\nthe one shortcut list and the Settings sections\n');
assert(N.SHORTCUTS.some((s) => s.keys === 'Ctrl K'), 'Ctrl K is in the shortcut list');
assert(N.SHORTCUTS.every((s) => s.keys && s.action && s.scope), 'every shortcut says its keys, what it does and where');
eq(N.SETTINGS_SECTIONS.map((s) => s.id), ['layout', 'general', 'shortcuts', 'shark', 'quiet', 'repos', 'voice', 'keys', 'phrase'], 'the Settings page has the brief\'s sections, and S79\'s safe phrase');
assert(N.SETTINGS_SECTIONS.filter((s) => !['layout', 'general', 'shortcuts', 'shark', 'phrase'].includes(s.id)).every((s) => typeof s.pending === 'string' && s.pending.length > 10), 'every section without controls yet says what comes and when');

process.stdout.write('\nS81: the Shark section\'s choices\n');
{
  const shape = require('./shark-shape');
  eq(N.SHARK_FRAME_RATES.map((r) => r.value), Array.from(shape.FRAME_RATES), 'the frame rates offered are exactly the shark clock\'s');
  eq(N.DEFAULT_SHARK_FRAME_RATE, shape.DEFAULT_FRAME_RATE, 'and the default is the clock\'s (30 fps)');
  eq(N.SHARK_COLOURS, ['Dusk', 'Dusk Nebula', 'Orion', 'Carina', 'Helix', 'Veil', 'Pillars', 'Rosette'], 'the colour family is the brief\'s eight, Dusk first');
  eq(N.normalizeSharkFrameRate(undefined), { rate: '30', fellBack: false }, 'nothing stored: 30 fps');
  eq(N.normalizeSharkFrameRate('144'), { rate: '144', fellBack: false }, 'a stored rate on the list is kept');
  for (const bad of ['90', 60, 'MAX', '', {}, true]) eq(N.normalizeSharkFrameRate(bad), { rate: '30', fellBack: true }, `${JSON.stringify(bad)}: 30 fps, reported`);
}

process.stdout.write('\nSettings: the shark frame rate reaches the shark (setSharkFrameRate, run as written)\n');
const sharkRateChecks = (async () => {
  const vm = require('vm');
  const src = require('fs').readFileSync(require('path').join(__dirname, 'shell-nav.js'), 'utf8');
  const slice = (start, endMarker) => { const a = src.indexOf(start); const b = src.indexOf(endMarker, a); assert(a > 0 && b > a, `shell-nav.js has ${start.trim()}`); return src.slice(a, b); };
  const rates = slice('  const SHARK_FRAME_RATES = Object.freeze([', ']);') + ']);';
  // Line ends may be CRLF (Windows checkout), so slice up to the next function, not to a newline.
  const kind = slice('  function errorKind(e) {', '  function h(doc, tag, opts, children) {');
  const fn = slice('    function setSharkFrameRate(rate) {', '    // A row that gives a switch its effect');
  const make = (onRate, saveOk) => {
    const ctx = { logs: [], saved: [], Promise, String, Object };
    ctx.sharkRateSel = { value: '30' };
    ctx.sharkStatus = { textContent: '' };
    ctx.state = { sharkFrameRate: '30' };
    ctx.deps = onRate === undefined ? {} : { onSharkFrameRate: onRate };
    ctx.log = (l) => ctx.logs.push(l);
    ctx.save = (p) => { ctx.saved.push(p); return Promise.resolve(saveOk !== false); };
    vm.createContext(ctx);
    ctx.set = vm.runInContext(`(function () { ${rates}\n${kind}\n${fn}\n return setSharkFrameRate; })()`, ctx);
    return ctx;
  };
  const settle = () => new Promise((r) => setImmediate(r));

  const taken = [];
  const ok = make((r) => { taken.push(r); return true; });
  eq(ok.set('60'), true, 'a listed rate is taken');
  await settle();
  eq([taken, ok.sharkStatus.textContent, ok.saved], [['60'], '', [{ uiSharkFrameRate: '60' }]], 'a running shark takes it at once, it is saved, and the status stays empty');

  const later = make(() => 'not-started');
  later.set('120'); await settle();
  assert(/next starts it/.test(later.sharkStatus.textContent), 'a shark not started yet: it says when the shark takes it');

  const refused = make(() => false);
  refused.set('144'); await settle();
  assert(/not applied/.test(refused.sharkStatus.textContent) && !/next starts it/.test(refused.sharkStatus.textContent), 'a running shark that refuses: "not applied", never "next starts it"');
  assert(refused.logs.some((l) => /REFUSED: the running shark refused/.test(l)), 'and Logs says so');

  const thrower = make(() => { const e = new TypeError('C:\\Users\\blue\\x'); throw e; });
  thrower.set('60'); await settle();
  assert(/not applied/.test(thrower.sharkStatus.textContent), 'a shark that throws: "not applied"');
  assert(thrower.logs.some((l) => /REFUSED: the shark could not take the frame rate \(TypeError\)/.test(l)), 'and Logs names the error kind');
  assert(!thrower.logs.join('').includes('Users'), 'never the error message');

  const unsaved = make(() => true, false);
  unsaved.set('60'); await settle();
  assert(/Not saved/.test(unsaved.sharkStatus.textContent), 'a failed save says "Not saved"');

  const bad = make(() => true);
  eq(bad.set('90'), false, 'a rate not on the list is refused');
  eq([bad.sharkRateSel.value, bad.saved.length], ['30', 0], 'the select goes back and nothing is saved');

  // app.js hands the clock's own answer back, and 'not-started' before the shark runs; startShark
  // reads the saved rate.
  const appSrc = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
  assert(/onSharkFrameRate: \(rate\) => \(sharkClock \? sharkClock\.setFrameRate\(rate\) : 'not-started'\)/.test(appSrc), 'app.js answers not-started until the shark has started');
  assert(/sharkFrameRate/.test(appSrc.slice(appSrc.indexOf('function startShark('), appSrc.indexOf('function startShark(') + 4000)), 'startShark reads the saved frame rate');
})();

process.stdout.write('\nSettings: the shark\'s inner glow (validSharkGlow, setSharkGlow, run as written)\n');
const sharkGlowChecks = sharkRateChecks.then(async () => {
  const vm = require('vm');
  const fs = require('fs');
  const pathMod = require('path');
  const src = fs.readFileSync(pathMod.join(__dirname, 'shell-nav.js'), 'utf8');
  const slice = (start, endMarker) => { const a = src.indexOf(start); const b = src.indexOf(endMarker, a); assert(a > 0 && b > a, `shell-nav.js has ${start.trim()}`); return src.slice(a, b); };
  eq(N.DEFAULT_SHARK_GLOW, { hot: '#ffb04a', deep: '#ff5a6a', strength: 100 }, 'the default glow is Dusk\'s');
  const renderer = fs.readFileSync(pathMod.join(__dirname, 'shark-renderer.js'), 'utf8');
  const dusk = /\bdusk:\s*\{[^}]*\}/.exec(renderer)[0];
  assert(dusk.includes(`hot: '${N.DEFAULT_SHARK_GLOW.hot}'`) && dusk.includes(`deep: '${N.DEFAULT_SHARK_GLOW.deep}'`) && /core: 0\.75\b/.test(dusk), 'and matches the renderer\'s Dusk (hot, deep, core 0.75)');
  eq(N.sharkGlowLook({ hot: '#112233', deep: '#445566', strength: 100 }), { hot: '#112233', deep: '#445566', core: 0.75 }, '100% is Dusk\'s core');
  eq(N.sharkGlowLook({ hot: '#112233', deep: '#445566', strength: 0 }).core, 0, '0% is core 0, which hides the glow');
  eq(N.sharkGlowLook({ hot: '#112233', deep: '#445566', strength: 200 }).core, 1.5, '200% doubles it');
  eq(N.normalizeSharkGlow(undefined), { glow: N.DEFAULT_SHARK_GLOW, fellBack: false }, 'nothing stored: Dusk\'s glow');
  eq(N.normalizeSharkGlow({ hot: '#000000', deep: '#ffffff', strength: 0 }), { glow: { hot: '#000000', deep: '#ffffff', strength: 0 }, fellBack: false }, 'a stored glow is kept');
  for (const bad of [{}, [], 'x', { hot: '#FFB04A', deep: '#ff5a6a', strength: 100 }, { hot: '#ffb04a', deep: 'red', strength: 100 }, { hot: '#ffb04a', deep: '#ff5a6a', strength: 201 },
    { hot: '#ffb04a', deep: '#ff5a6a', strength: -5 }, { hot: '#ffb04a', deep: '#ff5a6a', strength: 2.5 }, { hot: '#ffb04a', deep: '#ff5a6a', strength: '100' }, { hot: '#ffb04a', deep: '#ff5a6a', strength: 100, extra: 1 }]) {
    eq(N.normalizeSharkGlow(bad), { glow: N.DEFAULT_SHARK_GLOW, fellBack: true }, `${JSON.stringify(bad)}: Dusk's glow, reported`);
  }
  eq([N.sharkGlowStrengthText(0), N.sharkGlowStrengthText(55)], ['0% (hidden)', '55%'], 'the strength reads as a percent, 0 as hidden');
  const navSrc = fs.readFileSync(pathMod.join(__dirname, 'shell-nav.js'), 'utf8');
  assert(/0% hides it \(the thinking band, which shows Mako is thinking, stays\)/.test(navSrc) && !/hides it completely/.test(navSrc), 'the Settings text says the thinking band stays at 0% (the shader draws it at 0.35 of its strength when the core is 0)');
  // main.js checks the same shape when it saves settings.json (not on read: a bad hand edit falls back here).
  const mainSrc = fs.readFileSync(pathMod.join(__dirname, '..', 'main.js'), 'utf8');
  const mainFn = /function validSharkGlow\(v\) \{[\s\S]*?\n\}/.exec(mainSrc);
  assert(!!mainFn, 'main.js has validSharkGlow');
  const mainValid = vm.runInNewContext(`(${mainFn[0]})`, { Number, Object, Array });
  for (const v of [undefined, null, { hot: '#000000', deep: '#ffffff', strength: 0 }, {}, [], 'x', { hot: '#ffb04a', deep: '#ff5a6a' },
    { hot: '#FFB04A', deep: '#ff5a6a', strength: 100 }, { hot: '#ffb04a', deep: 'red', strength: 100 }, { hot: '#ffb04a', deep: '#FF5A6A', strength: 100 },
    { hot: '#ffb04a', deep: '#ff5a6a', strength: 201 }, { hot: '#ffb04a', deep: '#ff5a6a', strength: -5 }, { hot: '#ffb04a', deep: '#ff5a6a', strength: 2.5 },
    { hot: '#ffb04a', deep: '#ff5a6a', strength: '100' }, { hot: '#ffb04a', deep: '#ff5a6a', strength: 100, extra: 1 }]) {
    eq(mainValid(v), N.validSharkGlow(v), `main and the renderer agree on ${JSON.stringify(v)}`);
  }
  assert(/Object\.hasOwn\(partial, 'uiSharkGlow'\) && !validSharkGlow\(partial\.uiSharkGlow\)/.test(mainSrc) && !/validSharkGlow\(settings\.uiSharkGlow\)/.test(mainSrc) && /'uiSharkGlow'/.test(/const SETTING_KEYS = new Set\(\[([\s\S]*?)\]\)/.exec(mainSrc)[1]), 'main accepts uiSharkGlow, checks its shape on save and not on read');

  const consts = slice('  const SHARK_LOOKS = Object.freeze([', '  function normalizeSharkGlow(value) {');
  const kind = slice('  function errorKind(e) {', '  function h(doc, tag, opts, children) {');
  const fn = slice('    function setSharkGlow(next, opts) {', '    // The shark\'s look (S81, the colour family)');
  const make = (onGlow, saveOk) => {
    const ctx = { logs: [], saved: [], shown: 0, Promise, String, Object, Number };
    ctx.glowStatus = { textContent: '' };
    ctx.state = { sharkGlow: { hot: '#ffb04a', deep: '#ff5a6a', strength: 100 } };
    ctx.deps = onGlow === undefined ? {} : { onSharkGlow: onGlow };
    ctx.log = (l) => ctx.logs.push(l);
    ctx.showGlowControls = () => { ctx.shown++; };
    ctx.save = (p) => { ctx.saved.push(p); return Promise.resolve(saveOk !== false); };
    vm.createContext(ctx);
    ctx.set = vm.runInContext(`(function () { ${consts}\n${kind}\n${fn}\n return setSharkGlow; })()`, ctx);
    return ctx;
  };
  const settle = () => new Promise((r) => setImmediate(r));

  const taken = [];
  const ok = make((g) => { taken.push(g); return true; });
  eq(ok.set({ strength: 0 }), true, 'a strength of 0 is taken');
  await settle();
  eq([taken, ok.glowStatus.textContent, ok.saved], [[{ hot: '#ffb04a', deep: '#ff5a6a', strength: 0 }], '', [{ uiSharkGlow: { hot: '#ffb04a', deep: '#ff5a6a', strength: 0 } }]], 'a running shark takes the whole glow at once, it is saved, and the status stays empty');
  ok.set({ hot: '#40a8ff' }, { save: false }); await settle();
  eq([taken.length, ok.saved.length, ok.state.sharkGlow.hot], [2, 1, '#40a8ff'], 'a drag step is shown on the shark but not saved');

  const later = make(() => 'not-started');
  later.set({ deep: '#000000' }); await settle();
  assert(/^Saved\. .*next starts it/.test(later.glowStatus.textContent), 'a shark not started yet: it says when the shark takes it');
  const laterDrag = make(() => 'not-started');
  laterDrag.set({ deep: '#000000' }, { save: false }); await settle();
  assert(!/Saved/.test(laterDrag.glowStatus.textContent) && laterDrag.saved.length === 0, 'and a drag step never says "Saved"');

  const refused = make(() => false);
  refused.set({ strength: 50 }); await settle();
  assert(/not applied/.test(refused.glowStatus.textContent), 'a running shark that refuses: "not applied"');
  assert(refused.logs.some((l) => /REFUSED: the running shark refused the new glow/.test(l)), 'and Logs says so');
  const refusedDrag = make(() => false);
  refusedDrag.set({ strength: 50 }, { save: false }); await settle();
  assert(/^Not applied/.test(refusedDrag.glowStatus.textContent) && refusedDrag.saved.length === 0, 'a refused drag step says "Not applied", never "Saved"');

  const thrower = make(() => { throw new TypeError('C:\\Users\\blue\\x'); });
  thrower.set({ strength: 50 }); await settle();
  assert(/not applied/.test(thrower.glowStatus.textContent) && thrower.logs.some((l) => /could not take the glow \(TypeError\)/.test(l)) && !thrower.logs.join('').includes('Users'), 'a shark that throws: "not applied", Logs names the error kind only');

  const unsaved = make(() => true, false);
  unsaved.set({ strength: 50 }); await settle();
  assert(/Not saved/.test(unsaved.glowStatus.textContent), 'a failed save says "Not saved"');

  const bad = make(() => true);
  for (const b of [{ strength: 500 }, { strength: NaN }, { hot: 'red' }, { deep: '#FFFFFF' }, { extra: 1 }]) {
    eq(bad.set(b), false, `${JSON.stringify(b)} is refused`);
  }
  eq([bad.state.sharkGlow, bad.saved.length, /^Not changed/.test(bad.glowStatus.textContent)], [{ hot: '#ffb04a', deep: '#ff5a6a', strength: 100 }, 0, true], 'the glow stays, nothing is saved, and it says so');
  assert(bad.shown >= 5, 'and the controls go back to the glow in force');

  // app.js: the running shark takes it through setLook; one not started yet takes the saved glow
  // when startShark creates it.
  const appSrc = fs.readFileSync(pathMod.join(__dirname, 'app.js'), 'utf8');
  assert(/onSharkGlow: \(glow\) => \{\s*storedSharkGlow = glow;\s*if \(!sharkRenderer\) return 'not-started';\s*return sharkRenderer\.setLook\(window\.ccShellNav\.sharkGlowLook\(glow, storedSharkLook\)\);/.test(appSrc), 'app.js hands the glow, on the chosen look, to the running shark, or answers not-started');
  const start = appSrc.slice(appSrc.indexOf('function startShark('), appSrc.indexOf('function startShark(') + 4000);
  assert(/storedSharkGlow \? window\.ccShellNav\.sharkGlowLook\(storedSharkGlow, storedSharkLook\)/.test(start), 'startShark creates the shark with the saved glow');
});

process.stdout.write('\nSettings: the shark\'s look, the colour family (SHARK_LOOKS, setSharkLook, run as written)\n');
const sharkLookChecks = sharkGlowChecks.then(async () => {
  const vm = require('vm');
  const fs = require('fs');
  const pathMod = require('path');
  const src = fs.readFileSync(pathMod.join(__dirname, 'shell-nav.js'), 'utf8');
  const slice = (start, endMarker) => { const a = src.indexOf(start); const b = src.indexOf(endMarker, a); assert(a > 0 && b > a, `shell-nav.js has ${start.trim()}`); return src.slice(a, b); };
  eq(N.SHARK_LOOKS.map((l) => l.name), Array.from(N.SHARK_COLOURS), 'the looks offered are the colour family\'s eight, in its order, Dusk first');
  eq(N.DEFAULT_SHARK_LOOK, 'dusk', 'Dusk is the default');
  // Each look's id and glow are the renderer's own (shark-renderer.js LOOKS), so a pick draws what it says.
  const renderer = fs.readFileSync(pathMod.join(__dirname, 'shark-renderer.js'), 'utf8');
  for (const l of N.SHARK_LOOKS) {
    const m = new RegExp(`\\b${l.id}:\\s*\\{([^}]*)\\}`).exec(renderer);
    assert(!!m, `shark-renderer.js has the look ${l.id}`);
    const body = m ? m[1] : '';
    assert(body.includes(`name: '${l.name}'`) && body.includes(`hot: '${l.hot}'`) && body.includes(`deep: '${l.deep}'`) && new RegExp(`core: ${String(l.core).replace('.', '\\.')}\\b`).test(body),
      `${l.name}: its name, glow colours and strength (${l.core}) are the renderer's`);
  }
  eq(N.normalizeSharkLook(undefined), { look: 'dusk', fellBack: false }, 'nothing stored: Dusk');
  eq(N.normalizeSharkLook('orion'), { look: 'orion', fellBack: false }, 'a stored look on the list is kept');
  for (const bad of ['Orion', 'blend', '', 3, {}, ['dusk']]) eq(N.normalizeSharkLook(bad), { look: 'dusk', fellBack: true }, `${JSON.stringify(bad)}: Dusk, reported`);
  eq(N.sharkLookGlow('veil'), { hot: '#ff8fd0', deep: '#7a3cff', strength: 100 }, 'a look\'s own glow is its colours at 100%');
  eq(N.sharkGlowLook({ hot: '#112233', deep: '#445566', strength: 100 }, 'rosette').core, 0.9, '100% on Rosette is Rosette\'s core, not Dusk\'s');
  eq(N.sharkGlowLook({ hot: '#112233', deep: '#445566', strength: 50 }, 'carina').core, 0.43, 'and the percent is of the chosen look\'s strength');
  // main.js refuses a look not on the list when it saves; the lists are the same.
  const mainSrc = fs.readFileSync(pathMod.join(__dirname, '..', 'main.js'), 'utf8');
  const ids = /const SHARK_LOOK_IDS = (\[[^\]]*\]);/.exec(mainSrc);
  assert(!!ids, 'main.js has SHARK_LOOK_IDS');
  eq(ids ? vm.runInNewContext(ids[1]) : null, N.SHARK_LOOKS.map((l) => l.id), 'main.js\'s look ids are the renderer\'s');
  assert(/Object\.hasOwn\(partial, 'uiSharkLook'\) && !SHARK_LOOK_IDS\.includes\(partial\.uiSharkLook\)/.test(mainSrc) && /'uiSharkLook'/.test(/const SETTING_KEYS = new Set\(\[([\s\S]*?)\]\)/.exec(mainSrc)[1]), 'main accepts uiSharkLook and checks it on save');

  const consts = slice('  const SHARK_LOOKS = Object.freeze([', '  function normalizeSharkGlow(value) {');
  const kind = slice('  function errorKind(e) {', '  function h(doc, tag, opts, children) {');
  const fn = slice('    function setSharkLook(id) {', '    // A row that gives a switch its effect');
  const make = (onLook, saveOk) => {
    const ctx = { logs: [], saved: [], shown: 0, Promise, String, Object, Number };
    ctx.lookStatus = { textContent: '' };
    ctx.glowStatus = { textContent: 'old note' };
    ctx.sharkColourSel = { value: 'dusk' };
    ctx.state = { sharkLook: 'dusk', sharkGlow: { hot: '#40a8ff', deep: '#ff5a6a', strength: 0 } };
    ctx.deps = onLook === undefined ? {} : { onSharkLook: onLook };
    ctx.log = (l) => ctx.logs.push(l);
    ctx.showGlowControls = () => { ctx.shown++; };
    ctx.save = (p) => { ctx.saved.push(p); return Promise.resolve(saveOk !== false); };
    vm.createContext(ctx);
    ctx.set = vm.runInContext(`(function () { ${consts}\n${kind}\n${fn}\n return setSharkLook; })()`, ctx);
    return ctx;
  };
  const settle = () => new Promise((r) => setImmediate(r));
  const orionGlow = { hot: '#ffd1e8', deep: '#ff3fa4', strength: 100 };

  const taken = [];
  const ok = make((look, g) => { taken.push([look, g]); return true; });
  eq(ok.set('orion'), true, 'Orion is taken');
  await settle();
  eq(taken, [['orion', orionGlow]], 'a running shark gets the look with its own glow at once');
  eq([ok.state.sharkLook, ok.state.sharkGlow, ok.sharkColourSel.value], ['orion', orionGlow, 'orion'], 'the look and the glow controls now hold Orion\'s, replacing a custom glow');
  eq([ok.lookStatus.textContent, ok.glowStatus.textContent, ok.shown], ['', '', 1], 'no status left over, and the glow controls are redrawn');
  eq(ok.saved, [{ uiSharkLook: 'orion', uiSharkGlow: orionGlow }], 'the look is saved with its glow, so both agree after a restart');

  const later = make(() => 'not-started');
  later.set('helix'); await settle();
  assert(/brain tab next starts it/.test(later.lookStatus.textContent) && later.saved.length === 1, 'with the shark not started, it is saved and says when the shark takes it');
  const refused = make(() => false);
  refused.set('veil'); await settle();
  assert(/^Saved, but not applied/.test(refused.lookStatus.textContent) && refused.logs.some((l) => /refused the new look/.test(l)), 'a running shark that refuses it: said on the page and in Logs');
  const threw = make(() => { throw new TypeError('x'); });
  threw.set('carina'); await settle();
  assert(/^Saved, but not applied/.test(threw.lookStatus.textContent) && threw.logs.some((l) => /could not take the look \(TypeError\)/.test(l)), 'a shark that throws: said on the page and in Logs');
  const noSave = make(() => true, false);
  noSave.set('pillars'); await settle();
  assert(/^Not saved/.test(noSave.lookStatus.textContent), 'a save that fails says so');
  const bad = make(() => true);
  for (const b of ['blend', 'Orion', '', undefined]) eq(bad.set(b), false, `${JSON.stringify(b)} is refused`);
  eq([bad.state.sharkLook, bad.sharkColourSel.value, bad.saved.length, /^Not changed/.test(bad.lookStatus.textContent)], ['dusk', 'dusk', 0, true], 'the look stays, the list goes back to it, nothing is saved, and it says so');

  // The list is real choices now, with Dusk marked as the default; Reset the glow is the look's own.
  assert(!/no values yet/.test(src) && !/waits for Blue's answer on the looks setting/.test(src), 'no look is shown as "no values yet" or waiting');
  assert(/glowReset\.addEventListener\('click', \(\) => setSharkGlow\(sharkLookGlow\(state\.sharkLook\)\)\)/.test(src), 'Reset the glow puts back the chosen look\'s own glow');
  assert(/sharkColourSel\.addEventListener\('change', \(\) => setSharkLook\(sharkColourSel\.value\)\)/.test(src), 'a pick in the list sets the look');

  // app.js: the running shark takes the look and its glow in one setLook; startShark starts with them.
  const appSrc = fs.readFileSync(pathMod.join(__dirname, 'app.js'), 'utf8');
  assert(/onSharkLook: \(look, glow\) => \{\s*storedSharkLook = look;\s*storedSharkGlow = glow;\s*if \(!sharkRenderer\) return 'not-started';\s*return sharkRenderer\.setLook\(\{ look, \.\.\.window\.ccShellNav\.sharkGlowLook\(glow, look\) \}\);/.test(appSrc), 'app.js hands the look and its glow to the running shark, or answers not-started');
  const start = appSrc.slice(appSrc.indexOf('function startShark('), appSrc.indexOf('function startShark(') + 4000);
  assert(/storedSharkLook \? \{ look: storedSharkLook \} : \{\}/.test(start), 'startShark creates the shark with the saved look');
});

sharkLookChecks.then(() => {
  process.stdout.write(`\nshell-nav: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}, (e) => { process.stdout.write(`\nshell-nav: the shark frame-rate or glow checks threw: ${e && e.message}\n`); process.exit(1); });
