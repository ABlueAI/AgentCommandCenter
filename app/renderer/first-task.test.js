'use strict';
// Run: node app/renderer/first-task.test.js
// S100 (a): the Task from New agent is sent once, only into Claude Code's own ready input box. The
// sender runs against a simulated pane on a fake clock, with permission-mode-switch.js's real screen
// readers. The running app with the stub Claude is the `first-task` scenario (app/e2e).

const fs = require('fs');
const path = require('path');
const F = require('./first-task');
const screen = require('./permission-mode-switch');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const RULE = '─'.repeat(60);
const TASK = 'Add a "search" bar; keep $HOME & `ticks`';
const TRUST = [RULE, ' Do you trust the files in this folder?', ' ❯ 1. Yes, proceed', '   2. No, exit', ' Enter to confirm · Esc to cancel'];
const boxed = (text) => ['Claude Code', RULE, `❯ ${text}`, RULE, '  ? for shortcuts', ''];

// A pane: `at(t)` says what shows before the box takes over; the box then behaves like Claude Code's.
function pane(opts = {}) {
  const o = Object.assign({ readyAt: 1000, trustUntil: 0, shellAt: Infinity, takesPaste: true, takesEnter: 1, busyUntil: 0, paused: () => false, text: TASK }, opts);
  const p = { t: 0, box: '', pastes: [], enters: 0, sent: [], done: [], waits: [], o };
  p.lines = () => {
    if (o.linesNow) { const l = o.linesNow(p); if (l) return l; }
    if (p.t >= o.shellAt) return p.t >= o.readyAt ? [...boxed(p.box), 'PS C:\\work\\repo> '] : ['ended', 'PS C:\\work\\repo> '];
    if (p.t < o.readyAt) return ['Claude Code', ''];
    if (p.t < o.trustUntil) return TRUST;
    return boxed(p.box);
  };
  let tick = null;
  p.task = F.createFirstTask({
    text: o.text, screen, readLines: () => p.lines(),
    paste: (text) => { p.pastes.push({ t: p.t, text }); if (o.takesPaste) p.box = text; },
    write: (d) => { if (d !== '\r') throw new Error('only Enter'); p.enters += 1; if (p.enters >= o.takesEnter) { p.sent.push(p.box); p.box = ''; } },
    isBusy: () => p.t < o.busyUntil, isPaused: () => o.paused(p),
    onWait: (on) => p.waits.push(on), onDone: (r) => p.done.push(r),
    setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => { tick = null; }, now: () => p.t,
  });
  p.run = (ms) => { const end = p.t + ms; while (p.t < end) { p.t += 100; if (tick) tick(); } };
  p.task.start();
  return p;
}

process.stdout.write('\nsent once\n');
{
  const p = pane({ readyAt: 45000 });
  p.run(44000);
  eq([p.pastes.length, p.enters, p.done.length], [0, 0, 0], 'a slow start: nothing is typed before the box is up');
  p.run(60000);
  eq(p.sent, [TASK], 'then the Task is sent as typed, once');
  eq([p.pastes.length, p.enters], [1, 1], 'with one paste and one Enter, however long the pane stays open');
  eq(p.done, [{ ok: true, reason: null, typed: true }], 'and one outcome');
  p.task.start(); p.run(5000);
  eq(p.pastes.length, 1, 'a second start sends nothing');
}
{
  const p = pane({ busyUntil: 6000 });
  p.run(6000);
  eq(p.pastes.length, 0, 'it waits for the switch to auto mode');
  p.run(3000);
  eq(p.sent, [TASK], 'and is sent after it');
}
{
  const p = pane({ trustUntil: 600000 });
  p.run(400000);
  eq([p.pastes.length, p.enters, p.done.length], [0, 0, 0], 'a trust question: nothing is typed into it, and the wait does not run out');
  eq(p.waits, [true], 'the pane is told once that the Task is waiting');
  p.task.noteUserInput();
  p.run(220000);
  eq([p.waits, p.sent], [[true, false], [TASK]], 'after Blue answers it, the Task is sent once');
}
{
  const p = pane({ takesEnter: 2 });
  p.run(20000);
  eq([p.pastes.length, p.enters, p.sent], [1, 2, [TASK]], 'a lost Enter is pressed once more; the text is never pasted twice');
}
{
  const long = 'word '.repeat(39).trim();
  const p = pane({ text: long, linesNow: (q) => (q.t >= 1000 ? ['x', RULE, `❯ ${q.box.slice(0, 50)}`, `  ${q.box.slice(50, 120)}`, `  ${q.box.slice(120)}`, RULE, ''] : null) });
  p.run(5000);
  eq(p.sent, [long], 'a Task that wraps over several lines of the box is recognised');
}

process.stdout.write('\nnot sent, and said so\n');
const reason = (p) => (p.done[0] && !p.done[0].ok ? p.done[0].reason : null);
{
  const p = pane({ readyAt: Infinity }); p.run(200000);
  assert(/didn't appear within 120 s/.test(reason(p)) && p.pastes.length === 0, 'no input box in two minutes');
}
{
  const p = pane({ readyAt: Infinity, shellAt: 2000 }); p.run(3000);
  assert(/not running/.test(reason(p)) && p.pastes.length === 0, 'Claude ends early and leaves its shell: nothing is typed into it');
}
{
  const p = pane({ shellAt: 1000 }); p.run(5000);
  assert(/not running/.test(reason(p)) && p.pastes.length === 0, 'the same when its last box is still on screen above the shell prompt');
}
{
  // A narrow pane wraps PowerShell's prompt over several rows, and readLines gives them one by one.
  const long = 'PS C:\\Users\\blue\\projects\\alpha-worktrees\\agent-fix-the-login-page>';
  const rows = long.match(/.{1,24}/g);
  const p = pane({ linesNow: (x) => (x.t >= 1000 ? ['stub: ended early', ...rows, ''] : ['Claude Code', '']) }); p.run(3000);
  assert(rows.length > 2 && /not running/.test(reason(p)) && p.pastes.length === 0, 'the same when the shell prompt is wrapped over several rows');
  const q = pane({ linesNow: () => [...boxed(''), ...rows, ''] }); q.run(3000);
  assert(/not running/.test(reason(q)) && q.pastes.length === 0, 'and when the wrapped prompt sits under the last box');
  const r = pane({ readyAt: Infinity, linesNow: () => ['Reading', 'C:\\work\\repo\\a.js', 'then b -> c>', ''] }); r.run(3000);
  assert(r.done.length === 0, 'a path on a short row, with other text under it, is not taken for a prompt');
}
{
  const p = pane({ takesPaste: false }); p.run(20000);
  eq([p.pastes.length, p.enters], [1, 0], 'text that never shows in the box (a shell took it): Enter is never pressed');
  assert(/didn't press Enter/.test(reason(p)) && p.done[0].typed === true, 'and the reason says so');
}
{
  const p = pane({ takesEnter: 99 }); p.run(30000);
  eq([p.pastes.length, p.enters], [1, 2], 'an Enter that never sends is pressed at most twice');
  assert(/Enter did not send it/.test(reason(p)), 'then it is reported');
}
{
  const p = pane(); p.run(1300); p.task.noteUserInput(); p.run(5000);
  assert(/you typed in the pane first/.test(reason(p)) && p.pastes.length === 0, 'Blue types first: Mako stops');
}
{
  const p = pane({ paused: () => true }); p.run(5000);
  assert(/Pause all/.test(reason(p)) && p.pastes.length === 0, 'Pause all: nothing is typed');
  const q = pane({ paused: (x) => x.pastes.length > 0 }); q.run(5000);
  eq([q.pastes.length, q.enters, /before Mako pressed Enter/.test(reason(q))], [1, 0, true], 'Pause all between the paste and Enter: no Enter');
  const r = pane({ paused: () => { throw new Error('x'); } }); r.run(5000);
  eq(r.pastes.length, 0, 'an unreadable pause counts as paused');
}
{
  const p = pane(); p.run(500); p.task.stop('the pane was closed first'); p.run(5000);
  eq([p.pastes.length, p.done], [0, [{ ok: false, reason: 'the pane was closed first', typed: false }]], 'a pane that closes early: one outcome, nothing typed');
}
{
  const p = pane({ linesNow: () => { throw new Error('gone'); } }); p.run(500);
  assert(/could not be read/.test(reason(p)), 'an unreadable screen');
}
for (const [text, re] of [['!dir', /starts with !/], ['/clear', /starts with \//], ['# note', /starts with #/], ['& x', /starts with &/], ['a\\', /ends with/], ['a\nb', /line break/], ['  ', /no Task text/]]) {
  const p = pane({ text }); p.run(5000);
  assert(re.test(reason(p)) && p.pastes.length === 0, `${JSON.stringify(text)} is kept, not sent`);
}
assert(/already be in the pane/.test(F.describeFailure({ reason: 'x', typed: true })) && !/already/.test(F.describeFailure({ reason: 'x', typed: false })),
  'the message warns before a second paste only when the text may be in the pane');

process.stdout.write('\nthe line in the pane\n');
{
  const make = (tag) => ({ tag, children: [], attrs: {}, className: '', textContent: '', setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); c.parent = this; }, insertBefore(c, b) { this.children.splice(this.children.indexOf(b), 0, c); c.parent = this; },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    querySelector(s) { return this.children.find((c) => c.className === s.slice(1)) || null; } });
  const doc = { createElement: make };
  const host = make('div'); const body = make('div'); body.className = 'term-body'; host.appendChild(body);
  let copied = 0;
  F.showBar(doc, host, { message: 'waiting', text: '<b>x</b>' });
  const bar = F.showBar(doc, host, { message: 'not sent', text: '<b>x</b>', onCopy: () => { copied += 1; } });
  eq(host.children.map((c) => c.className), ['first-task-bar', 'term-body'], 'one line, above the terminal; a new one replaces it');
  eq(bar.children.map((c) => c.textContent), ['not sent', '<b>x</b>', 'Copy Task', 'Close'], 'the reason, the Task as plain text, Copy and Close');
  bar.children[2].onclick(); eq(copied, 1, 'Copy asks for the copy');
  bar.children[3].onclick(); eq(host.children.length, 1, 'Close takes the line away');
}

process.stdout.write('\napp.js wiring\n');
{
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert(html.indexOf('src="first-task.js"') > html.indexOf('src="permission-mode-switch.js"') && html.indexOf('src="first-task.js"') < html.indexOf('src="app.js"'), 'loaded after the screen readers and before app.js');
  assert(/startModeSwitch\(res\.switchMode\);\n\s*startFirstTask\(\);/.test(app), 'started only once main accepted the start, after the mode switch began');
  assert(/isBusy: \(\) => modeSwitch !== null/.test(app), 'and it waits for that switch');
  assert(/term\.paste\(text\);\n\s*\},\n\s*write: \(data\) => cc\.ptyWrite\(id, data\)/.test(app), 'the text goes through xterm\'s paste and Enter through pty-write, main\'s one checked path');
  assert(/firstTask\.stop\('you paused or interrupted/.test(app) && /t\.firstTask\.stop\('its process exited'\)/.test(app) && /firstTask\.stop\('the pane was closed first'\)/.test(app), 'pause, interrupt, exit and close each stop it');
  assert((app.match(/sendTask: true/g) || []).length === 1, 'only the New agent dialog asks for it (a crew has its own opening message)');
}

process.stdout.write(`\nfirst-task: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
