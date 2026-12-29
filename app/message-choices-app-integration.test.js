'use strict';
// Run: node app/message-choices-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S81 (docs/COMPOSER-V1.md V2): Repo, Tier and Model on the brain tab's message box, in the real
// renderer, picked with real keys and sent with a real click through main's composer-send.js
// (message-choices-app-harness.js). Not covered: what a real Composer does with the line.

const { spawnSync } = require('child_process');
const path = require('path');
const { parseHarnessReports, describeReport } = require('./harness-report');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('message-choices-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function eq(a, b, label) {
  if (JSON.stringify(a) === JSON.stringify(b)) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label} (got ${JSON.stringify(a)})\n`); failed++; }
}

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'message-choices-app-harness.js')];
if (process.platform === 'linux') args.unshift('--no-sandbox'); // containers run Electron as root
const run = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 120000 });
const parsed = parseHarnessReports(run.stdout);
const report = parsed.reports[0] || null;
eq(report !== null && report.ok === true && run.status === 0, true, 'the harness ran to the end');
if (!report || !report.ok) process.stderr.write(`exit ${run.status} ${run.error ? run.error.message : ''}\n${report ? describeReport(report) : parsed.error}\n${JSON.stringify(report && report.fatal)}\n${String(run.stderr || '').slice(-2000)}\n`);
const S = (report && report.scenarios) || {};
const paste = (t) => [`\u001b[200~${t}\u001b[201~`, '\r'];
const values = (r) => r && r.lists.map((b) => b.value);

eq(S.off, [0, 1, 2].map(() => ({ value: 'auto', off: true })), 'with the Composer off, all three are on auto and can\'t be opened');
eq(S.repos, ['auto', 'AgentCommandCenter', 'site.v2'], 'Repo offers the projects by name');
eq(S.picked && S.picked.writes, paste('Fix the menu\n\nMy picks for this message: repo site.v2; tier 2 (waits for my "start"), unless the work needs a higher one.'), 'the pane gets Blue\'s words, then his picks');
eq(values(S.picked), ['auto', 'auto', 'auto'], 'after it is sent, all three are back on auto');
eq(S.next && S.next.writes, paste('And the footer'), 'so the next message goes as typed');
eq(S.gone && S.gone.writes, [], 'a repository that left the projects folder sends nothing');
eq(S.gone && S.gone.note, 'Not sent: A pick under Repo, Tier or Model can\'t be used (that repository is not on the rail any more)', 'and the box says why');
eq(values(S.gone), ['site.v2', 'auto', 'auto'], 'and the pick stays, for Blue to change');

process.stdout.write(`\nmessage-choices-app-integration: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
