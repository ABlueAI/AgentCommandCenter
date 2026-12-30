'use strict';
// Run: node app/brain-model-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S18 (docs/COMPOSER-V1.md V3, "Every node and card shows its model"), in the real renderer with main's
// real pane-model.js over session records on disk (brain-model-app-harness.js): each agent's node, its
// hover line, its In-focus card and its permission card name the model its last reply came from; a model
// changed in the pane is followed; an agent with no known model shows none; a refusal is logged once.
//
// Not covered: a live Claude Code writing the record (its form was checked on real records of 2026-12-30).

const { spawnSync } = require('child_process');
const path = require('path');
const { parseHarnessReports, describeReport } = require('./harness-report');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('brain-model-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
const args = [path.join(__dirname, 'brain-model-app-harness.js')];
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

process.stdout.write('\neach agent names its model\n');
const A = S.shown || {};
const ids = A.ids || {};
const node = (list, id) => (list || []).find((n) => n.id === id) || {};
assert(A.arrived === true, 'the models arrive by themselves');
eq([ids.a, ids.b, ids.c, ids.d].map((id) => node(A.nodes, id).model), ['Opus 5.6 high', 'Sonnet 5.6 medium', 'Haiku 4.5', ''], 'on the nodes; the agent with no known model shows none');
eq(node(A.nodes, ids.a).lines, ['Working · waiting 0 min', 'Opus 5.6 high'], 'on a line of its own under the state');
eq(node(A.nodes, ids.d).lines, ['Working · waiting 0 min'], 'and no empty line where there is none');
assert(/ · Opus 5\.6 high$/.test(node(A.nodes, ids.a).title), `in the hover line (got ${node(A.nodes, ids.a).title})`);
assert(/ · waiting 0 min · Sonnet 5\.6 medium$/.test(A.permission || ''), `on the permission card (got ${A.permission})`);
eq(A.cards, { a: 'Opus 5.6 high', d: '–' }, 'in the In-focus card, where the row was always empty');
const hit = (p, q) => p.box[0] < q.box[2] - 0.5 && q.box[0] < p.box[2] - 0.5 && p.box[1] < q.box[3] - 0.5 && q.box[1] < p.box[3] - 0.5;
for (const [what, list] of [['in a large window', A.nodes || []], [`in a window ${(A.small || {}).width} pixels wide`, (A.small || {}).nodes || []]]) {
  eq(list.map((n) => n.whole), [true, true, true, true], `${what} every model is whole on its node`);
  eq(list.flatMap((p, i) => list.slice(i + 1).filter((q) => hit(p, q)).map((q) => `${p.id}/${q.id}`)), [], `${what} no node covers another`);
}

process.stdout.write('\nthe model changes in the pane\n');
eq(S.switched, { followed: true, card: 'Haiku 4.5 low' }, 'the node and the card follow, with no status event');

process.stdout.write('\nhow often it is asked\n');
const P = S.pace || {};
assert(P.burst <= 1, `50 redraws ask at most once (got ${P.burst})`);
eq(P.hidden, 0, 'never while another tab shows');

process.stdout.write('\na refusal\n');
eq(S.refused, { logged: true, lines: 1, kept: 'Sonnet 5.6 medium' }, 'one Logs line for the run of failures, and what was known stays');

process.stdout.write('\nthe run itself\n');
eq(report && report.remote, [], 'nothing asked the network');
eq(report && report.consoleErrors, [], 'no page errors');

process.stdout.write(`\nbrain-model-app-integration: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
