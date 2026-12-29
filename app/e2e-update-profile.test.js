'use strict';
// Run: node app/e2e-update-profile.test.js
//
// S74: the parts of app/e2e/update-profile.js that need no window: which Logs lines count as a saved file
// that can't be read, what is taken for an older Mako, how the planted run is judged, and that CI runs it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { SCENARIOS, PLANTED, useMako, oldApp, plantedProblem, unreadable } = require('./e2e/update-profile.js');

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed++; process.stdout.write(`  ✓ ${label}\n`); }
  else { failed++; process.stdout.write(`  x ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); }
}

// Lines as Mako wrote them in a run with damaged files (2026-12-29), then in a run with good ones.
for (const line of [
  '[authority] stored level not recognised; using medium',
  '[build-mode] beta: Steady (The build mode could not be read (the file is not a build-mode file Mako knows), so it shows steady.)',
  '[main error] [quick-links] operation=list result=refused reason=config-unknown-field',
  '[main error] [TIMING +746ms] [session-memory] refused [session-memory-invalid]',
  '[resume] could not read what to offer: resume-offer-unreadable',
]) check(`counts as unreadable: ${line.slice(0, 60)}`, unreadable(`before\n${line}\nafter`).join() === line);
const good = [
  '[main error] [TIMING +876ms] agent-prs: PR data for beta is incomplete: Pull-request data can\'t be read (no gh sign-in)',
  '[main error] [safe-phrase] Tier 3 refused: Windows-protected storage (safeStorage) is not available',
  '[quick-links-ui] operation=list result=ok count=3',
  '[resume] 1 Claude pane(s) were open when Mako last closed; offering Resume or Start fresh',
];
check('lines that are not about a saved file don\'t count', unreadable(good.join('\n')).length === 0, unreadable(good.join('\n')));

check('the planted run is right when exactly the named checks fail', plantedProblem(PLANTED.slice().reverse(), PLANTED) === null);
check('planted damage nobody noticed is named', plantedProblem(PLANTED.slice(1), PLANTED) === `not noticed: ${PLANTED[0]}`);
check('a check that failed though nothing was planted for it is named', plantedProblem([...PLANTED, 'save'], PLANTED) === 'also failed: save');
check('there is one real run and one planted run', SCENARIOS.map((s) => s.id).join() === 'update-profile,update-profile-planted');
check('useMako is there for a later version to call', typeof useMako === 'function');

const why = (dir) => { try { oldApp(dir); return null; } catch (e) { return e.message; } };
check('no older Mako named is refused', /--old needs/.test(why(null)), why(null));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'update-profile-'));
try {
  check('a folder with no Mako is refused', /app\/main\.js is missing/.test(why(tmp)), why(tmp));
  fs.mkdirSync(path.join(tmp, 'app', 'e2e'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'app', 'main.js'), '');
  fs.writeFileSync(path.join(tmp, 'app', 'e2e', 'cut-checks.js'), '');
  check('one whose packages are not installed is refused', /node_modules\/electron is missing/.test(why(tmp)), why(tmp));
  fs.mkdirSync(path.join(tmp, 'app', 'node_modules', 'electron'), { recursive: true });
  check('a whole one is taken', why(tmp) === null, why(tmp));
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
const here = why(path.join(__dirname, '..'));
check('this very checkout is refused: nothing would be updated', /names this checkout itself/.test(here || '') || /electron is missing/.test(here || ''), here);

const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'update-profile.yml'), 'utf8');
check('CI runs it on every pull request, on Windows, both runs', /^ {2}pull_request:/m.test(yml) && /runs-on: windows-latest/.test(yml) && /run: node e2e\/update-profile\.js --old \.\.\/\.\.\/old-mako --artifacts e2e-artifacts\r?$/m.test(yml));
check('against the commit just before it', /fetch-depth: 2\r?$/m.test(yml) && /git worktree add --detach \.\.\/old-mako 'HEAD\^1'\r?$/m.test(yml));
check('and no step may fail quietly, and it can only read', !/continue-on-error/.test(yml) && /^permissions:\r?\n {2}contents: read\r?$/m.test(yml) && !/secrets\./.test(yml));

process.stdout.write(`\ne2e-update-profile: ${passed} passed, ${failed} failed\n`);
if (failed || passed !== 19) process.exit(1);
