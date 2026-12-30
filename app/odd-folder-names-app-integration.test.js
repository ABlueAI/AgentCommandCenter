'use strict';
// Run: node app/odd-folder-names-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: projects with spaces, signs and accents in their folder names, in the running app
// (e2e/odd-folder-names.js says what is done with them, and what is not covered).

const { runScenario } = require('./e2e/cut-checks.js');
const { EXPECTED_MAIN_ERRORS } = require('./e2e/cut-check-scenarios.js');
const { scenario, PROJECTS, REFUSED } = require('./e2e/odd-folder-names.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('odd-folder-names-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}
const isWindows = process.platform === 'win32';
// The [main error] lines this run brings by design; any other one fails it.
const EXPECTED_LOGS = [
  ...EXPECTED_MAIN_ERRORS,
  /agent-prs: gh gave no PR data for .+ \(exit-\d+: /, // no gh sign-in in a test profile
  /agent-prs: PR data for .+ is incomplete: [^\r\n]* \(git: (?:ok|no-default-branch, [^;\r\n]*); GitHub: network-error\)$/, // the harness refuses GitHub reads
  /\[build-mode\] refused get: not-readable \(build mode: not a repository name\)$/, // the PR's follow-up
  /Agent pane started WITHOUT the ABlueAgent token/,
  /(?:pty-start|New agent|Open in VS Code) refused: (?:cwd-)?forbidden-char$/, // the refused projects
  /remove-agent.*1 uncommitted or untracked file/, // Remove, while the stray file is there
  ...(isWindows ? [] : [/\[safe-phrase\] Tier 3 refused: Windows-protected storage/]),
];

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

async function main() {
  const S = await run(false);
  const projects = S.projects || [];
  assert(projects.length === PROJECTS.length, `${PROJECTS.length} projects were tried`, projects.length);
  for (const name of REFUSED) {
    const no = (S.refused || []).find((r) => r.name === name) || {};
    const says = (list) => Array.isArray(list) && list.length === 1 && list[0].includes(name) && /% & \| \^.*\[ \]/.test(list[0]);
    assert(no.picked && says(no.shell) && no.panes === 0, `"${name}": + Shell says once why Mako refuses the folder, and leaves no pane`, no);
    assert(says(no.vscode), `"${name}": Open in VS Code says once why it does not open`, no.vscode);
    assert(says(no.agent) && no.started === 0, `"${name}": New agent says once why, and starts nothing`, no);
  }
  for (const p of projects) {
    assert(p.picked, `"${p.name}": can be picked in the repository list`);
    assert(p.shellHere, `"${p.name}": + Shell opens in it and shows its name unspoiled`, p.prompt);
    assert(p.oldHere, `"${p.name}": a Claude pane starts in the agent folder that carries its name`, p.oldCwd);
    if (!isWindows) continue;
    assert(p.newHere && p.newSaid === '', `"${p.name}": New agent makes a folder and its pane starts there`, { said: p.newSaid, made: p.made, cwd: p.newCwd });
    assert((p.removes || []).length === (p.oldLeftOut ? 1 : 2), `"${p.name}": Remove was tried on ${p.oldLeftOut ? 'the new agent' : 'the old agent and the new one'}`, p.removes);
    for (const x of p.removes || []) {
      assert(x.keptIt && /1 uncommitted or untracked file/.test(String(x.refused)), `"${p.name}": Remove of ${x.dir} refuses over a new file with an accented name, and keeps it`, x);
      assert(x.said === null && x.gone, `"${p.name}": with the file gone, Remove of ${x.dir} works`, x);
    }
  }
  assert(S.stillPicked, 'after a restart the last project is still picked');
  assert((S.resumeRows || []).length === 1 && S.resumeRows[0].includes(S.resumeName), 'after a restart the one Resume row names its folder unspoiled', S.resumeRows);
  assert(S.resumed, 'Resume starts the same session in the same folder', S.resumedCall);
  assert(Array.isArray(S.pageErrors) && S.pageErrors.length === 0, 'no uncaught error in the page', S.pageErrors);
  const odd = (S.errors || []).filter((l) => !EXPECTED_LOGS.some((re) => re.test(l)));
  assert(Array.isArray(S.errors) && S.errors.length > 0 && odd.length === 0, 'Logs, before and after the restart, hold no error but the expected ones', odd);

  const P = await run(true);
  const p = (P.projects || [])[0] || {};
  assert(p.picked === true && p.shellHere === false && p.oldHere === false && !!p.oldCwd
    && /plain>/.test(String(p.prompt).replace(/\s+/g, '')),
    'planted: panes opened in another project are noticed, both the shell and the agent', { shell: p.prompt, agent: p.oldCwd });

  process.stdout.write(`\nodd-folder-names-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
