'use strict';
// Run: node app/brain-ask-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S81: Ask why, Ask Mako and What next? in the real renderer (brain-ask-app-harness.js; only main is
// replaced), with real mouse presses: each writes one ready question into the message box and sends
// nothing; only Blue's own press on Send sends it, and nothing is typed into any agent's pane.
//
// Not covered: a real Composer's answer (main and the Composer pane are stand-ins here).

const { spawnSync } = require('child_process');
const path = require('path');
const { parseHarnessReports, describeReport } = require('./harness-report');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('brain-ask-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const childEnv = Object.assign({}, process.env);
delete childEnv.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'brain-ask-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 120000 });
const parsed = parseHarnessReports(run.stdout);
const report = parsed.reports[0] || null;
const ranWhole = report !== null && report.ok === true && run.status === 0;
assert(ranWhole, 'the harness ran whole and ended cleanly');
if (!ranWhole) process.stderr.write(`harness exit ${run.status} signal ${run.signal} ${run.error ? run.error.message : ''}\n${report ? describeReport(report) : `no report: ${parsed.error}`}\nfatal: ${JSON.stringify(report && report.fatal)}\n${String(run.stderr || '').slice(-3000)}\n`);
const A = (report && report.scenarios && report.scenarios.ask) || {};
const at = (k) => A[k] || {};

assert(at('off').disabled === true && /Composer pane is running/.test(at('off').title), 'Composer pane off: Ask Mako is off and says why');
eq(A.turnedOn, true, 'the Composer pane starts: the open card\'s button turns on by itself');
for (const [k, words] of [['askMako', /^About ".+: it has been working.*How is it going/], ['askWhy', /^About ".+: it has been waiting on me.*Why does it need me/], ['whatNext', /^".+ has finished\. What should happen next\?$/]]) {
  const s = at(k);
  assert(words.test(s.text || ''), `${k}: its question is in the message box, alone (got ${JSON.stringify(s.text)})`);
  eq([s.focused, s.caretAtEnd, s.sendOff], [true, true, false], `${k}: the cursor is after it and Send is on`);
  assert(/^Not sent yet/.test(s.note || ''), `${k}: the line under the box says it is not sent`);
  assert(!/unknown/i.test(s.text || ''), `${k}: no words about a repo Mako doesn't know`);
  assert(!/PRINTED BY THE AGENT/.test(s.text || ''), `${k}: nothing the agent printed is copied`);
}
eq(A.sentBefore, [], 'three asks send nothing by themselves');
eq([A.sent, A.sentWords, A.cleared], [1, true, true], 'one press on Send sends exactly those words, once, and empties the box');
eq(A.writes, [], 'nothing was typed into any agent\'s pane');
eq(report && report.remote, [], 'nothing asked the network');
eq(report && report.consoleErrors, [], 'no page errors');

process.stdout.write(`\nbrain-ask-app-integration: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
