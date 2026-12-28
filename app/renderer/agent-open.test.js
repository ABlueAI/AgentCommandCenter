'use strict';
// Run: node app/renderer/agent-open.test.js
// S100 (b): what a click on an agent in the left list does. The clicks themselves, in the real page,
// are checked by app/agent-list-app-integration.test.js.

const assert = require('assert');
const O = require('./agent-open');

let passed = 0, failed = 0;
function test(label, fn) {
  try { fn(); passed += 1; process.stdout.write(`  ✓ ${label}\n`); }
  catch (e) { failed += 1; process.stderr.write(`  ✗ FAIL: ${label}: ${e.message}\n`); }
}
const pane = (id, status = 'working', live = true) => ({ id, status, live });
const mine = { provider: 'claude', automatic: false };
const show = (panes, activeId) => O.choose({ panes, activeId, record: mine });

test('one pane is shown, running or ended', () => {
  assert.deepStrictEqual(show([pane('a')]), { kind: 'show', paneId: 'a' });
  assert.deepStrictEqual(show([pane('a', '', false)]), { kind: 'show', paneId: 'a' });
  assert.deepStrictEqual(show([pane('a')], 'a'), { kind: 'show', paneId: 'a' }, 'already in front');
});
test('a running pane comes before an ended one', () => assert.strictEqual(show([pane('a'), pane('b', '', false)]).paneId, 'a'));
test('the one waiting for Blue comes first, then the newest', () => {
  assert.strictEqual(show([pane('a', 'attention'), pane('b')]).paneId, 'a');
  assert.strictEqual(show([pane('a'), pane('b')]).paneId, 'b');
  for (const s of require('./agent-list').NEEDS_PANE_STATES) assert.strictEqual(show([pane('a', s), pane('b')]).paneId, 'a', s);
});
test('clicking again goes to the agent\'s next pane, and round', () => {
  assert.strictEqual(show([pane('a'), pane('b')], 'b').paneId, 'a');
  assert.strictEqual(show([pane('a'), pane('b')], 'a').paneId, 'b');
});
test('no pane: Mako\'s own agent starts with its own CLI', () => {
  for (const cli of ['claude', 'codex', 'gemini']) assert.deepStrictEqual(O.choose({ panes: [], record: { provider: cli, automatic: false } }), { kind: 'start', cli });
});
test('no pane, and not Mako\'s, a routine\'s, or of an unknown kind: its card, nothing starts', () => {
  for (const record of [null, undefined, { provider: 'claude', automatic: true }, { provider: null }, { provider: 'other' }]) {
    assert.deepStrictEqual(O.choose({ panes: [], record }), { kind: 'card' });
  }
  assert.strictEqual(O.choose({ panes: [pane('a')], record: null }).kind, 'show', 'an open pane is shown whoever made the folder');
});

process.stdout.write(`\nagent-open: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
