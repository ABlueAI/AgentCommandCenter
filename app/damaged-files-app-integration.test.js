'use strict';
// Run: node app/damaged-files-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: Mako's own saved files damaged, and put right by clicks in the running app
// (e2e/damaged-files.js says what is done, and what is not covered).

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario } = require('./e2e/damaged-files.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('damaged-files-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label, detail) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); failed++; }
}
async function run(planted) {
  const S = {};
  const r = await runScenario(scenario(S, planted), { artifactsDir: process.env.MAKO_E2E_ARTIFACTS || null, keep: false });
  assert(!r.error && !r.skipped && r.checks.length > 0 && r.checks.every((c) => c.ok), `${planted ? 'planted' : 'real'}: the run went through`,
    r.error || r.skipped || r.checks.filter((c) => !c.ok));
  return S;
}
const one = (list, name) => Array.isArray(list) && list.length === 1 && list[0].includes(name);
const none = (list) => Array.isArray(list) && list.length === 0;

async function main() {
  const S = await run(false);
  assert(S.healthy && S.healthy.recorded && none(S.healthy.lines), 'whole files: the session is recorded and no line shows', S.healthy);
  assert(one(S.settingsLines, 'settings.json') && /keeps that file.*Pause all.*Authority is Medium/.test(S.settingsLines[0]), 'damaged settings: the window says so, and what a fresh start does', S.settingsLines);
  assert(S.view === 'agents', 'after "Start with fresh settings" Mako starts and shows the agents, not Logs', S.view);
  assert(Array.isArray(S.lines) && S.lines.length === 2 && one(S.lines.slice(0, 1), 'session-memory.json') && one(S.lines.slice(1), 'agent-records.json'),
    'a line for the sessions and one for the agent names', S.lines);
  assert(Array.isArray(S.done) && S.done.length === 2 && S.done.every((t) => t.startsWith('Done.')), '"Start a new list" says it is done, for each', S.done);
  assert(none(S.left), 'OK takes the lines away', S.left);
  assert((S.kept || []).length === 3 && S.kept.every((k) => k.same), 'all three damaged files are kept whole under another name', S.kept);
  assert(S.recorded, 'a Claude pane opened then is recorded');
  assert(S.resumeRows === 1, 'after a restart it is offered for Resume', S.resumeRows);
  assert(none(S.after) && none(S.listAfter), 'after a restart no line is left', [S.after, S.listAfter]);
  assert(none(S.pageErrors), 'no uncaught error in the page', S.pageErrors);

  const P = await run(true);
  const U = P.unread || {};
  assert(one(U.lines, "can't open its settings file") && JSON.stringify(U.buttons) === '["Try again"]' && U.stillThere === 1,
    'settings that can\'t be read but aren\'t damaged: only "Try again", and the line comes back while it still can\'t', U);
  assert(U.after && none(U.after.lines) && none(U.after.asides), 'once the file is back, "Try again" starts Mako and nothing was set aside', U.after);
  const R = P.refused || {};
  assert(one(R.lines, 'That did not work: the file reads well again') && R.enabled && none(R.asides) && R.whole,
    'a click on a file repaired meanwhile is refused on the line, which stays, and the file is left alone', R);
  assert(P.later && none(P.later.lines) && P.later.untouched, 'Later: the line goes and the file is left as it is', P.later);
  assert(one(P.again, 'session-memory.json'), 'Later: the next start says it again', P.again);
  assert(P.planted && P.planted.recorded === false && P.planted.stillDamaged, 'planted: a button that sets nothing aside is noticed', P.planted);

  process.stdout.write(`\ndamaged-files-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
