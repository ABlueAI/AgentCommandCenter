'use strict';
// Run: node app/agent-names-app-integration.test.js
//
// S100 part (f): the name Blue gave an agent shows in the agent list, on its tab, in its pane's
// header, in Ctrl K and in the resume list, also after a restart. ONE test that reads all of them,
// from the REAL page in a REAL Electron window (agent-names-app-harness.js; only main is stubbed, and
// the names, the resume offer and the saved arrangement go through their real files on disk).
//
// Where it runs: Windows CI. On Linux with no display it says SKIPPED and exits 0 (as
// agent-list-app-integration.test.js does); run it under `xvfb-run -a`.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('agent-names-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
function finish() {
  process.stdout.write(`\nagent-names-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-names-'));
let report = null;
let run;
try {
  const env = Object.assign({}, process.env, { MAKO_NAMES_DATA: data });
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [path.join(__dirname, 'agent-names-app-harness.js')];
  // Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
  if (process.platform === 'linux') args.unshift('--no-sandbox');
  run = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 180000 });
  try { report = JSON.parse(String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'))); } catch { report = null; }
} finally {
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
assert(report !== null, 'the harness produced a JSON report');
if (!report) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal}\n${String(run.stderr || '').split('\n').slice(-25).join('\n')}\n`);
  finish();
}
assert(report.ok === true, `every step ran (${report.fatal}) ${(report.out && report.out.log) || ''}`);
const o = report.out || {};

// "password" is a word the saved layout's rules refuse in a title: the name shows on the tab all the same.
const NAMED = '“Fix the password page”';
const unnamed = (o.made && o.made.list && o.made.list[1]) || '';
assert(/^\d{1,2} [A-Z][a-z]{2} · Add a search bar$/.test(unnamed), `an agent with no name goes by its date and task (got ${JSON.stringify(unnamed)})`);

function everywhere(what, seen, { panes, resume }) {
  process.stdout.write(`\n${what}\n`);
  const s = seen || {};
  eq(s.list, [NAMED, unnamed], 'the agent list');
  eq(s.palette, [NAMED, unnamed].map((n) => `Agent: ${n}`), 'Ctrl K');
  eq(s.panes, panes.map((n) => `${n} · Builder`), 'each pane\'s header');
  // In pane order (pty1 first), so two names on each other's tabs would fail here.
  eq(s.tabs, panes.map((n) => `${n} · Builder`), 'each tab');
  eq(s.resume, resume.map((n) => `${n} · Builder`), 'the resume list');
  eq(s.notes, [], 'nothing is said to be missing');
}
everywhere('two new agents', o.made, { panes: [NAMED, unnamed], resume: [] });
eq(o.savedTitles, ['Terminal 1', 'Terminal 2'], 'a saved arrangement holds no name');
everywhere('after Restore Saved Arrangement', o.restored, { panes: [NAMED, unnamed], resume: [] });
everywhere('after Reset Current Arrangement', o.reset, { panes: [NAMED, unnamed], resume: [] });
const small = (o.small && o.small.drawn) || [];
assert(small.length === 2 && small.every((d) => d.width >= 60 && d.seen), `side by side in a 980 pixel window, both names are drawn on their tabs (got ${JSON.stringify(small)})`);
everywhere('after a restart', o.restarted, { panes: [], resume: [unnamed, NAMED] });
// The first pane after the restart is pty1 again, but for the other agent: the arrangement saved
// before must not bring the first agent's name back onto it.
eq((o.started || []).map((s) => s.id), ['pty1', 'pty2'], 'the restarted Mako numbers its panes from pty1 again');
everywhere('both resumed, in the other order', o.resumed, { panes: [unnamed, NAMED], resume: [] });
everywhere('and the arrangement saved before the restart put back', o.resumedRestored, { panes: [unnamed, NAMED], resume: [] });

process.stdout.write('\nthe file with the names can\'t be read\n');
const u = o.unread || {};
eq(u.notes, ['The agents\' names could not be read; see Logs.', 'The agents\' names could not be read; see Logs.'], 'the list and the resume offer both say so');
eq(u.list, ['agent/agentaaa', 'agent/agentbbb'], 'and the list falls back to the branches');
eq(report.consoleErrors, [], 'the page logged no error');
finish();
