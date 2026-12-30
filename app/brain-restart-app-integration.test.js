'use strict';
// Run: node app/brain-restart-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S80 (docs/COMPOSER-V1.md "V5"): "this was running when Mako stopped", in the real window with real mouse
// presses and typing (brain-restart-app-harness.js), over a real event log that an earlier run left.
// Not covered: a real worker pane coming back; the launcher refuses a lane's resume until it is wired.

const { spawnSync } = require('child_process');
const path = require('path');
const { parseHarnessReports, describeReport } = require('./harness-report');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('brain-restart-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
const args = [path.join(__dirname, 'brain-restart-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 180000 });
const parsed = parseHarnessReports(run.stdout);
const report = parsed.reports[0] || null;
const ranWhole = report !== null && report.ok === true && run.status === 0;
assert(ranWhole, 'the harness ran the whole scenario and ended cleanly');
if (!ranWhole) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal} ${run.error ? run.error.message : ''}\n${report ? describeReport(report) : `no report: ${parsed.error}`}\nfatal: ${JSON.stringify(report && report.fatal)}\n${String(run.stderr || '').slice(-3000)}\n`);
}
const C = ((report && report.scenarios) || {}).card || {};

process.stdout.write('\nThe card\n');
eq([C.mounted, C.whileOff], [true, ''], 'with the Composer switched off nothing shows');
assert(C.visible === true && /This was running when Mako stopped/.test(C.text || ''), 'switched on, it shows on the brain tab');
for (const [lane, words] of [['build', 'in the middle of its work'], ['tests', 'waiting on you'], ['deploy', 'in the middle of its work'], ['docs', 'had not started yet']]) {
  assert(new RegExp(`${lane} \\(a worker on login-page, in shop\\)[^.]*${words}`).test(C.text || ''), `${lane}: ${words}`);
}
process.stdout.write('\nRestart\n');
eq(C.afterCodeClick, false, 'a click from code restarts nothing');
assert(/Not done: no pane <img src=x/.test(C.refused || ''), 'a restart that is refused says why, as text only');
eq(C.xss, false, 'and no script ran from it');
assert(/build is back in a new pane/.test(C.restarted || ''), 'his next click brings it back, and the row says so');
assert(/Safe phrase/.test(C.phraseAsked || '') && /restart deploy of login-page/.test(C.phraseAsked || ''), 'Tier 3 opens the safe phrase window, for this very worker');
eq(C.beforePhrase, 2, 'and nothing restarts before the phrase');
eq(C.phrases, [[{ kind: 'restart', task_id: 'login-page', lane_id: 'deploy' }, 'blue coral']], 'the typed phrase goes to its own check only');
eq(C.calls, [['build', null, false], ['tests', 'start', false], ['deploy', 'phrase', false]], 'each reached the dispatch core once, under its own tier');
process.stdout.write('\nDrop\n');
eq([C.beforeSure, C.onRecordAfterDrop], [true, false], 'the first click drops nothing; the second is on record, so the next start won\'t show it');
eq(C.gone, true, 'with every worker dealt with, the card goes away');

process.stdout.write('\nThe run itself\n');
eq(report && report.remote, [], 'nothing asked the network');
eq(report && report.consoleErrors, [], 'no page errors');

process.stdout.write(`\nbrain-restart-app-integration: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
