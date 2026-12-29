'use strict';
// Run: node app/mic-drop.test.js
// A microphone that drops out mid-dictation keeps what it heard, in real Electron with Chromium's
// fake microphone (mic-drop-harness.js). The rules are in renderer/stt-dictation.test.js.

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
const args = [path.join(__dirname, 'mic-drop-harness.js')];
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(electron, args, { env, encoding: 'utf8', timeout: 60000, windowsHide: true });
const line = String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'));
const got = line ? JSON.parse(line) : null;
assert(got && got.ok, `the harness ran${got && got.ok ? '' : ` (${JSON.stringify(got)} ${run.error || ''} ${String(run.stderr || '').slice(-400)})`}`);
if (got && got.ok) {
  const { out } = got;
  const last = out.statuses.at(-1);
  assert(out.recording === true, 'Dictate recorded the fake microphone');
  assert(!out.stillRecording && !out.busy, 'when the microphone goes, Dictate stops by itself');
  assert(out.hasRetry === true && last.kept === true, `what it heard is kept for Try again (${JSON.stringify(last)})`);
  const s = Number((/The (\d+) s it heard is kept/.exec(last.detail) || [])[1]);
  assert(last.state === 'error' && s >= 2 && s <= 6, `about the 3 seconds recorded, not an empty clip (${s} s)`);
}

process.stdout.write(`\nmic-drop: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
