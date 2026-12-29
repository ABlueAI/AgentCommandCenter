'use strict';
// Run: node app/renderer/close-ask.test.js
// S100 (e): which closes ask first. Real clicks on both ✕ buttons are in
// app/shell-nav-app-integration.test.js.

const assert = require('assert');
const { question } = require('./close-ask');
const { STATES } = require('../pane-status/pane-status-protocol');

let passed = 0, failed = 0;
function test(label, fn) {
  try { fn(); passed += 1; process.stdout.write(`  ✓ ${label}\n`); }
  catch (e) { failed += 1; process.stderr.write(`  ✗ FAIL: ${label}: ${e.message}\n`); }
}
const ask = (status, more) => question({ agent: true, name: 'Builder · "Search bar"', status, ...more });

test('every pane-status word: only the ones with no turn running close at once', () => {
  const closes = STATES.filter((s) => ask(s) === null).sort();
  assert.deepStrictEqual(closes, ['exited', 'failed', 'idle', 'turn ended']);
});
test('a working agent asks, by its name', () => assert.match(ask('working'), /^Builder · "Search bar" is still working\.\n\nClose it anyway\?/));
test('one waiting for an answer asks', () => assert.match(ask('attention'), /waiting for your answer/));
test('no status, an unknown one or a word Mako doesn\'t know counts as working', () => {
  for (const s of ['', undefined, null, 'unknown', 'something new']) assert.match(ask(s), /may still be working/, String(s));
});
test('an ended process closes at once whatever its last status', () => assert.strictEqual(ask('working', { ended: true }), null));
test('a plain shell closes at once', () => assert.strictEqual(question({ agent: false, status: '' }), null));
test('nothing known at all asks, with a plain name', () => assert.match(question(), /^This agent may still be working/));

process.stdout.write(`\nclose-ask: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
