'use strict';

// S80: main's side of the brain tab's "Raw terminal" (composer-output.js), and that main.js and the
// preload bridge wire it so the window can only read.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createComposerPane } = require('./composer-pane');
const { createComposerOutput, NEW_PANE, STATES } = require('./composer-output');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); } catch (e) { failed += 1; console.log(`  x FAIL: ${name}\n${e.stack}`); }
}
const make = (o) => createComposerOutput({ status: () => ({ state: 'running', reason: 'C:\\secret' }), ...o });

test('all of it, then only what came after', () => {
  const out = make();
  out.add('pty3', 'one ');
  out.add('pty3', 'two');
  const a = out.read(0);
  assert.deepEqual([a.ok, a.text, a.cut, a.next, a.cols, a.rows], [true, 'one two', false, 2, 120, 32]);
  assert.equal(out.read(a.next).text, '');
  out.add('pty3', ' three');
  assert.deepEqual([out.read(a.next).text, out.read(a.next).cut], [' three', false]);
});

test('without a place it answers the state only, never the reason or the words', () => {
  const out = make();
  out.add('pty3', 'words');
  assert.deepEqual(out.read(null), { ok: true, state: 'running', next: 1 });
  assert.deepEqual(out.read(undefined), { ok: true, state: 'running', next: 1 });
  assert.ok(!JSON.stringify(out.read(0)).includes('secret'));
});

test('only the newest is kept, and a reader that missed some is told', () => {
  const out = make({ maxChars: 10 });
  out.add('p', 'aaaaa');
  out.add('p', 'bbbbb');
  assert.equal(out.read(0).cut, false);
  out.add('p', 'ccccc');
  assert.deepEqual([out.read(0).text, out.read(0).cut], ['bbbbbccccc', true]);
  assert.deepEqual([out.read(1).text, out.read(1).cut], ['bbbbbccccc', false]);
  out.add('p', 'one piece over the limit is kept whole');
  assert.equal(out.read(3).text, 'one piece over the limit is kept whole');
});

test('a restarted pane follows the old one, below a line that says so', () => {
  const out = make();
  out.add('pty3', 'old');
  out.add('pty9', 'new');
  out.add('pty9', '!');
  assert.equal(out.read(0).text, `old${NEW_PANE}new!`);
  assert.ok(NEW_PANE.startsWith('\x1b[?1049l')); // the old pane may have died in full-screen mode
  assert.match(NEW_PANE, /\[Mako's pane started again here\](\r\n){32}$/);
});

test('a place that is not one is refused; output that is not text is left out', () => {
  const out = make();
  out.add('p', undefined);
  out.add('p', Buffer.from('x'));
  out.add('p', '');
  assert.equal(out.read(0).next, 0);
  for (const bad of [-1, 1.5, NaN, Infinity, '0', {}, [], true, 1]) assert.deepEqual(out.read(bad), { ok: false, reason: 'bad-request' }, String(bad));
});

test('every state composer-pane.js can be in is passed on', () => {
  const src = fs.readFileSync(path.join(__dirname, 'composer-pane.js'), 'utf8');
  const named = [...src.matchAll(/\bstate = '([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(named)].sort(), [...STATES].sort());
  assert.equal(typeof createComposerPane, 'function');
  for (const state of STATES) assert.equal(make({ status: () => ({ state }) }).read(null).state, state);
});

test('a state that cannot be read, or that is no known one, is "unknown"', () => {
  assert.equal(make({ status: () => { throw new Error('x'); } }).read(0).state, 'unknown');
  assert.equal(make({ status: () => ({ state: '<b>' }) }).read(0).state, 'unknown');
  assert.throws(() => createComposerOutput({}), /status is required/);
});

test('main.js feeds it the Composer pane only, and the window can only read', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
  const main = src('main.js');
  assert.equal(main.split('composerOutput.add(').length, 2);
  assert.match(main, /const composerPaneHost = createComposerPaneHost\(\{[\s\S]*?\n {2}track: \(id, child\) => child\.onData\(\(data\) => composerOutput\.add\(id, data\)\),\n[\s\S]*?\n\}\);/);
  assert.match(main, /\nhandleTrustedIpc\('composer-output-read', \(since\) => composerOutput\.read\(since\)\);\n/);
  assert.match(src('preload.js'), /\n {2}composerOutputRead: \(since\) => ipcRenderer\.invoke\('composer-output-read', since\),\n/);
});

console.log(`composer-output: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
