'use strict';
// Run: node app/red-node-pulse.test.js
// docs/COMPOSER-V1.md V7: a node that turns red pulses once. Measured in real Electron with the real
// stage and stylesheet (red-node-pulse-harness.js); numbers are milliseconds into the pulse at which
// the node was drawn, null for no pulse.

const { spawnSync } = require('child_process');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const electron = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.RED_PULSE_SHOTS;
const args = [path.join(__dirname, 'red-node-pulse-harness.js')];
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(electron, args, { env, encoding: 'utf8', timeout: 60000, windowsHide: true });
const line = String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'));
const got = line ? JSON.parse(line) : null;
assert(got && got.ok, `the harness ran${got && got.ok ? '' : ` (${JSON.stringify(got)} ${run.error || ''} ${String(run.stderr || '').slice(-400)})`}`);
if (got && got.ok) {
  const { out } = got;
  const is = (name, want, label) => assert(JSON.stringify(out[name]) === JSON.stringify(want), `${label} (${JSON.stringify(out[name])})`);
  is('working', { a: null, b: null }, 'working agents don\'t pulse');
  is('turnsRed', { a: 0, b: null }, 'the node that turns red pulses, the other doesn\'t');
  is('timing', { duration: 1200, iterations: 1, says: 1200 }, 'one pulse, as long in the stylesheet as in the code');
  is('redrawnMidway', { a: 400, b: null }, 'a redraw in the middle goes on from there');
  is('clickedMidway', { a: 700, b: null }, 'so does a click on another node');
  is('afterIt', { a: null, b: null }, 'after its 1.2 seconds a redraw doesn\'t start it again');
  is('stillRedLater', { a: null, b: null }, 'nor a minute later, still red');
  is('answered', { a: null, b: null }, 'answered: no pulse');
  is('asksAgain', { a: 0, b: null }, 'the next question pulses again');
  is('redWhileAway', { a: null, b: 0 }, 'an agent that turned red while another tab was open pulses when Blue is back; one he saw already doesn\'t');
  is('newWaitWhileAway', { a: 0, b: null }, 'one that went on and asked again while he was away pulses when he is back');
  is('redrawnWhileAway', { a: null, b: null }, 'a redraw while Blue is elsewhere (a pane opened or closed) starts no pulse');
  is('backAfterThat', { a: 0, b: null }, 'so it pulses when he is back');
  is('statusLost', { b: null, a: null }, 'a status that can\'t be read shows no pulse');
  is('statusBack', { a: null, b: null }, 'and the same wait doesn\'t pulse again when it can be read');
  is('pausedView', { a: null, b: null }, 'the view is paused: nothing pulses');
  is('resumedView', { a: 0, b: null }, 'resumed: the one that turned red meanwhile pulses');
  is('pausedMidway', { a: null, b: null }, 'pausing the view in the middle of a pulse ends it');
  is('foldedWorking', { alpha: null }, 'a folded group of working agents doesn\'t pulse');
  is('foldedRed', { alpha: 0 }, 'a folded group pulses when an agent in it turns red');
  is('foldedSecondRed', { alpha: 0 }, 'and once more for the second one');
  const fanned = Object.entries(out.fannedOut || {}).filter(([, v]) => v !== null);
  assert(JSON.stringify(fanned) === '[["g4",200]]', `fanned out in the middle: only the newest one goes on pulsing (${JSON.stringify(out.fannedOut)})`);
  is('reducedMotion', { y: null }, 'Windows asks for less motion: no pulse');
  assert(out.reducedDot === true, 'and the red dot keeps its steady ring');
}

process.stdout.write(`\nred-node-pulse: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
