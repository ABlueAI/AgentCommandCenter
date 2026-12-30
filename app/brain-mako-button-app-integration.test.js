'use strict';
// Run: node app/brain-mako-button-app-integration.test.js   (Linux: under xvfb-run -a)
//
// Issue #1212: in a small window a task node lay over the Mako button, the one that opens "What Mako
// knows", so a click on its middle opened the agent instead. Measured in the real renderer
// (brain-mako-button-app-harness.js; only main is replaced) with three and with eight made-up
// agents, at 1440 x 900, 1200 x 860, 1024 x 768 and 980 x 640: no node touches the button, every point of it
// takes the click, every node stays inside the stage with its own middle free, and a real mouse
// press on the button's middle opens the panel.
//
// Not covered: more rows than fit above the button (renderer/brain-stage.test.js has that case with
// made-up sizes), and Windows text scaling above 100%.

const { spawnSync } = require('child_process');
const path = require('path');
const { parseHarnessReports, describeReport } = require('./harness-report');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('brain-mako-button-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
const args = [path.join(__dirname, 'brain-mako-button-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 180000 });
const parsed = parseHarnessReports(run.stdout);
const report = parsed.reports[0] || null;
const ranWhole = report !== null && report.ok === true && run.status === 0;
assert(ranWhole, 'the harness ran every scenario and ended cleanly');
if (!ranWhole) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal} ${run.error ? run.error.message : ''}\n${report ? describeReport(report) : `no report: ${parsed.error}`}\nfatal: ${JSON.stringify(report && report.fatal)}\n${String(run.stderr || '').slice(-3000)}\n`);
}
const S = (report && report.scenarios) || {};

function free(m, agents, what) {
  const nodes = m.nodes || [];
  eq(nodes.length, agents, `${what}: ${agents} nodes`);
  eq([m.over, m.free], [[], 81], `${what}: no node touches the Mako button, and all 81 points of it take the click`);
  eq([m.outside, nodes.filter((n) => !n.own).map((n) => n.id)], [[], []], `${what}: every node is inside the stage and its own middle is free`);
}

const raised = [];
for (const [name, agents] of [['three', 3], ['eight', 8]]) {
  process.stdout.write(`\n${agents} agents\n`);
  const sizes = (S[name] || {}).sizes || [];
  eq(sizes.length, 4, 'measured at four window sizes');
  for (const m of sizes) {
    const asked = m.asked.join(' x ');
    const got = asked === m.window.join(' x ');
    free(m, agents, `window ${m.window.join(' x ')}`);
    // The bottom row's own place is 88% down the stage, beside the button, so a bottom row that
    // ends above the button was moved there by the rule under test.
    const last = m.nodes.reduce((a, n) => (n.b > a.b ? n : a));
    if (last.b <= m.button.t) raised.push(asked);
    // The two small sizes, where the fault was, fit any screen the tests run on. A larger one may not.
    if (m.asked[0] <= 1024) assert(got, `the window really was ${asked} (got ${m.window.join(' x ')})`);
    else if (!got) process.stdout.write(`  - NOT MEASURED at ${asked}: this screen gave ${m.window.join(' x ')}\n`);
    if (got && m.asked[0] === 1440) {
      const at = ((last.t + last.b) / 2 - m.stage.t) / m.stage.h;
      assert(Math.abs(at - 0.88) < 0.01, `at ${asked} the bottom row stays in its own place, 88% down the stage (got ${(at * 100).toFixed(1)}%)`);
    }
  }
}
eq(raised.filter((x) => x === '1024 x 768' || x === '980 x 640').length, 4, `the case is real: at both small sizes, with three and with eight agents, the bottom row had to go above the button (all: ${raised.join(', ')})`);

process.stdout.write('\nthe button works\n');
const T = S.three || {};
eq([T.opened, T.focusId], [true, null], 'a real press on the button\'s middle opens What Mako knows, and no agent\'s card');
const N = S.note || {};
assert(N.grew === true, 'a longer note makes the button taller');
free(N.at || {}, 3, 'with the longer note, and no redraw');

process.stdout.write('\nthe run itself\n');
eq(report && report.remote, [], 'nothing asked the network');
eq(report && report.consoleErrors, [], 'no page errors');

process.stdout.write(`\nbrain-mako-button-app-integration: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
