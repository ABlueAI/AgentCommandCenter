'use strict';
// Run: node app/composer/lane-watch.test.js
//
// S78: the lane watch (lane-watch.js) on a fake clock. V3a: a failed lane gets one re-brief, a second
// failure turns the node red once and no third brief is allowed; turns ended by Blue, a usage reset,
// Pause all or Esc don't count. V4a: a pane idle past the grace time is due a receipt read ("receipt
// not received"). V4d: the long-run warning fires once and stops nothing. V7: five failed tries in a
// row fire once per run; a usage stop shows "waiting for reset at HH:MM" and holds the warnings.

const { createLaneWatch, LONG_RUN_MS, RECEIPT_GRACE_MS, FAILED_TRIES_LIMIT } = require('./lane-watch');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

function rig() {
  let clock = Date.parse('2026-12-08T10:00:00Z');
  const w = createLaneWatch({ now: () => new Date(clock), formatTime: (d) => d.toISOString().slice(11, 16) });
  return { w, advance: (ms) => { clock += ms; } };
}
const OK = { state: 'ok', receipt: { outcome: 'done' } };
const FAILED = { state: 'ok', receipt: { outcome: 'failed' } };
const NONE = { state: 'none', why: 'no_receipt' };
const types = (sigs) => sigs.map((s) => s.type).join(',');

process.stdout.write('Defaults\n');
assert(LONG_RUN_MS === 90 * 60 * 1000 && FAILED_TRIES_LIMIT === 5 && RECEIPT_GRACE_MS === 15000, '90-minute long run, 5 failed tries, 15-second receipt grace');

process.stdout.write('V3a: one re-brief, never a third try\n');
{
  const { w } = rig();
  assert(w.mayBrief('p') === null && !w.isRebrief('p'), 'the first brief may go in');
  w.onBriefSent('p'); w.onState('p', 'working'); w.onState('p', 'turn_ended');
  let s = w.onReceipt('p', FAILED);
  assert(types(s) === 'rebrief_allowed' && s[0].reason === 'the receipt says failed', 'a receipt saying "failed" is the first failure: one re-brief is allowed');
  assert(w.mayBrief('p') === null && w.isRebrief('p'), 'the re-brief may go in, and is marked as the re-brief (the core checks the tier for it)');
  assert(w.onReceipt('p', FAILED).length === 0, 'reading the same turn\'s receipt again counts nothing more');
  w.onBriefSent('p'); w.onState('p', 'working'); w.onState('p', 'turn_ended');
  s = w.onReceipt('p', NONE);
  assert(types(s) === 'no_receipt,lane_failed' && s[1].reason === 'no receipt', 'a second failure (a turn with no receipt) turns the node red with the reason');
  const refusal = w.mayBrief('p');
  assert(refusal && refusal.code === 'rebrief_limit_reached' && /no receipt/.test(refusal.reason), 'no third brief: refused with rebrief_limit_reached and the last reason');
  w.onBriefSent('p'); w.onState('p', 'turn_ended');
  assert(!types(w.onReceipt('p', FAILED)).includes('lane_failed'), 'Blue is told once, not again on later failures');
}
{
  const { w } = rig();
  w.onBriefSent('p'); w.onState('p', 'turn_ended');
  const s = w.onReceipt('p', { state: 'unreadable', reason: 'outcome: invalid' });
  assert(types(s) === 'receipt_unreadable,rebrief_allowed', 'an unreadable receipt shows "receipt unreadable" and counts as a failure');
}
{
  const { w } = rig();
  w.onBriefSent('p'); w.onState('p', 'working');
  assert(w.onReceipt('p', NONE).length === 0, 'no receipt while the worker still works is not a failure');
  w.onState('p', 'turn_ended');
  assert(w.onReceipt('p', OK).length === 0 && w.mayBrief('p') === null && !w.isRebrief('p'), 'a done receipt is no failure');
}
for (const [label, excuse] of [
  ['waits on Blue', (w) => w.onState('p', 'needs_you')],
  ['is paused', (w) => w.onState('p', 'paused')],
  ['was interrupted', (w) => w.onInterrupt('p')],
  ['waits for a usage reset', (w) => w.onUsageLimit('p', '2026-12-08T13:00:00Z')],
]) {
  const { w } = rig();
  w.onBriefSent('p'); w.onState('p', 'working');
  excuse(w);
  w.onState('p', 'turn_ended');
  assert(w.onReceipt('p', NONE).length === 0 && !w.isRebrief('p'), `a turn that ends because the pane ${label} doesn't count`);
}
{
  const { w } = rig();
  w.onBriefSent('p'); w.onState('p', 'needs_you'); w.onState('p', 'working'); w.onState('p', 'turn_ended');
  assert(types(w.onReceipt('p', NONE)) === 'no_receipt,rebrief_allowed', 'once Blue answered and the worker went on, a turn with no receipt counts again');
}

process.stdout.write('V4a: receipt not received\n');
{
  const { w, advance } = rig();
  w.onBriefSent('p'); w.onState('p', 'working');
  advance(60 * 1000);
  assert(w.tick().length === 0, 'a working pane is not due a receipt');
  w.onState('p', 'unknown'); // the reporter went silent: no Stop ever arrived, status aged out
  advance(RECEIPT_GRACE_MS - 1);
  assert(w.tick().length === 0, 'not before the grace time');
  advance(1);
  assert(types(w.tick()) === 'receipt_due', 'an idle pane with no receipt is due a receipt read');
  const s = w.onReceipt('p', { state: 'none', why: 'not_received' });
  assert(types(s) === 'receipt_not_received,rebrief_allowed', 'no record at all is "receipt not received", and V3a\'s re-brief still happens');
  assert(w.tick().length === 0, 'a turn already counted is not due again');
}

process.stdout.write('V4d: long run\n');
{
  const { w, advance } = rig();
  w.onBriefSent('p'); w.onState('p', 'working');
  advance(LONG_RUN_MS - 1);
  assert(w.tick().length === 0, 'not before 90 minutes');
  advance(1);
  const s = w.tick();
  assert(types(s) === 'long_run' && s[0].minutes === 90, 'at 90 minutes with no receipt: "long run"');
  advance(60 * 60 * 1000);
  assert(w.tick().length === 0, 'told once');
  assert(w.view('p').long_run === true && w.mayBrief('p') === null, 'it stops nothing: the lane can still be briefed');
}
{
  const { w, advance } = rig();
  w.onBriefSent('p'); w.onState('p', 'turn_ended'); w.onReceipt('p', OK);
  advance(LONG_RUN_MS * 2);
  assert(w.tick().length === 0, 'a lane with a done receipt gets no long-run warning');
}

process.stdout.write('V7: failed tries and waiting for reset\n');
{
  const { w } = rig();
  w.onBriefSent('p');
  for (let i = 1; i < FAILED_TRIES_LIMIT; i++) assert(w.onToolResult('p', false) === null, `failed try ${i}: no signal yet`);
  const s = w.onToolResult('p', false);
  assert(s && s.type === 'failed_tries' && s.tries === 5, 'the fifth failed try in a row: "stalled" with the count');
  assert(w.onToolResult('p', false) === null, 'told once per run of failures');
  w.onToolResult('p', true);
  for (let i = 1; i < FAILED_TRIES_LIMIT; i++) w.onToolResult('p', false);
  assert(w.onToolResult('p', false).type === 'failed_tries', 'a success ends the run; a new run of 5 is told again');
  assert(w.mayBrief('p') === null, 'failed tries stop nothing');
}
{
  const { w, advance } = rig();
  w.onBriefSent('p'); w.onState('p', 'working');
  const s = w.onUsageLimit('p', '2026-12-08T13:05:00Z');
  assert(s.type === 'waiting_for_reset' && s.label === 'waiting for reset at 13:05' && s.reset_at === '2026-12-08T13:05:00Z', 'a usage stop shows "waiting for reset at HH:MM"');
  assert(w.onUsageLimit('p', '2026-12-08T13:05:00Z') === null, 'the same reset time is shown once');
  assert(w.isWaitingForReset('p'), 'the pane is waiting for its reset');
  for (let i = 0; i < 6; i++) w.onToolResult('p', false);
  assert(!w.view('p').failed_tries, 'failed tries while waiting for a reset are not a stall');
  advance(LONG_RUN_MS);
  assert(w.tick().every((x) => x.type !== 'long_run'), 'no long-run warning while it waits for the reset');
  assert(w.onUsageLimit('p', 'soon').type === 'warning', 'a usage stop with no readable time is a named warning');
  advance(4 * 60 * 60 * 1000);
  assert(!w.isWaitingForReset('p'), 'after the reset time it no longer waits');
}

process.stdout.write(`\ncomposer-lane-watch: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
