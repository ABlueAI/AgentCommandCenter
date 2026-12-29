'use strict';
// Run: node app/new-agent-window-app-integration.test.js
//
// S100 part (c): the New agent window has one plain line per role and Enter starts the agent, checked
// with real key presses and clicks in the REAL page in a REAL Electron window
// (new-agent-window-app-harness.js; only main is stubbed).
//
// Where it runs: Windows CI. On Linux with no display it says SKIPPED and exits 0 (as
// agent-list-app-integration.test.js does); run it under `xvfb-run -a`.

const { spawnSync } = require('child_process');
const path = require('path');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('new-agent-window-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
function finish() {
  process.stdout.write(`\nnew-agent-window-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
delete env.MAKO_NEW_AGENT_SHOTS;
const args = [path.join(__dirname, 'new-agent-window-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 180000 });
let report = null;
try { report = JSON.parse(String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'))); } catch { report = null; }
assert(report !== null, 'the harness produced a JSON report');
if (!report) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal}\n${String(run.stderr || '').split('\n').slice(-25).join('\n')}\n`);
  finish();
}
assert(report.ok === true, `every step ran (${report.fatal}) ${(report.out && report.out.log) || ''}`);
const o = report.out || {};

const rows = o.rows || [];
eq(rows.map((r) => r.role), ['builder', 'reviewer', 'codebase-scout', 'web-scout', 'source-scout', 'operator', 'video-scout', 'page-reader', 'plain'], 'all nine roles, in the order they had');
eq(rows.map((r) => r.name), o.labels, 'each row names its role as the panes do');
for (const r of rows) assert(/^[A-Z].{20,80}\.$/.test(r.line) && r.oneLine, `${r.role}: one whole line ("${r.line}")`);
assert(!/\p{Extended_Pictographic}/u.test(rows.map((r) => r.name + r.line).join('')), 'no emoji in the rows');
for (const s of o.sizes || [{}]) assert(s.seen === true, `Create & Launch is in sight without scrolling, with the longest options, ${s.w} wide`);

const extra = { builder: ['builderOpts'], reviewer: ['targetRow'], 'codebase-scout': ['targetRow'], 'video-scout': ['videoScoutOpts'], 'page-reader': ['pageReaderOpts'], plain: ['cliRow'] };
for (const [i, r] of rows.entries()) {
  eq((o.chosen || [])[i], { role: r.role, pressed: [r.role], shown: extra[r.role] || [] }, `a click chooses ${r.role} and shows its options`);
}

const name = o.fromName || {};
eq([(name.made || []).map((m) => m.name), name.started, name.open], [['Fix it'], 1, false], 'Enter in the Name box starts one agent with that name and closes the window');
const row = o.fromRow || {};
eq([(row.made || []).length, row.open], [1, false], 'Enter after a click on a role starts one agent');

const n = o.not || {};
eq(n.held, true, 'an Enter still held down from opening the window starts nothing');
eq(n.otherRow, { open: true, role: 'reviewer' }, 'Enter on another role chooses it, and starts nothing');
eq(n.notes, { open: true, text: '\n' }, 'Enter in the notes box is a new line');
eq(n.dropdown, true, 'Enter on a dropdown starts nothing');
eq(n.cancel, false, 'Enter on Cancel closes the window');
eq(n.nothing, { made: 0, started: 0, panes: 0 }, 'and none of those made an agent or a pane');
eq(report.consoleErrors, [], 'the page logged no error');
finish();
