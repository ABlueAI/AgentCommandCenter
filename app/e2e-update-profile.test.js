'use strict';
// Run: node app/e2e-update-profile.test.js
//
// S74: the parts of app/e2e/update-profile.js that need no window: which Logs lines count as a saved file
// that can't be read, what is taken for an older Mako, how the planted run is judged, and that CI runs it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { SCENARIOS, PLANTED, useMako, oldApp, plantedProblem, unreadable, unsaid } = require('./e2e/update-profile.js');

const WANT = 26;
let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed++; process.stdout.write(`  ✓ ${label}\n`); }
  else { failed++; process.stdout.write(`  x ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); }
}

// The lines as Mako wrote them in a run with damaged files (2026-12-29), then in a run with good ones.
const bad = [
  ['settings.json', '[authority] stored level not recognised; using medium'],
  ['build-modes.json', '[build-mode] beta: Steady (The build mode could not be read (the file is not a build-mode file Mako knows), so it shows steady.)'],
  ['quick-links.json', '[main error] [quick-links] operation=list result=refused reason=config-unknown-field'],
  ['session-memory.json', '[main error] [TIMING +746ms] [session-memory] refused [session-memory-invalid]'],
  ['session-memory.json', '[resume] could not read what to offer: resume-offer-unreadable'],
];
// These as the app's source writes them (shell-nav.js, brain-stage.js, main.js, pane-status-install-id.js); no run has shown them.
const alsoBad = [
  ['settings.json (the look)', '[shell] stored shark look not recognised; using Dusk'],
  ['settings.json (the look)', '[brain] stored shark view not recognised; showing the shark'],
  ['the saved pane layout', '[main error] [dockview-layout] dockview-layout-load REFUSED: made-up reason'],
  ['pane-status-install-id', "[main error] pane status: pane-status-install-id didn't hold a valid id; replaced it with a new one"],
  ['agent-records.json', '[main error] agent records refused: made-up reason'],
];
for (const [name, line] of [...bad, ...alsoBad]) {
  const found = unreadable(`before\n${line}\nafter`);
  check(`counts as ${name} being unusable: ${line.slice(0, 50)}`, found.length === 1 && found[0].name === name && found[0].line === line, found);
}
check('with every damaged file named, none is missing', unsaid(unreadable(bad.map((x) => x[1]).join('\n'))).length === 0);
check('a damaged file Logs says nothing about is named', unsaid(unreadable(bad.slice(1).map((x) => x[1]).join('\n'))).join() === 'settings.json');
const good = [
  '[main error] [TIMING +876ms] agent-prs: PR data for beta is incomplete: Pull-request data can\'t be read (no gh sign-in)',
  '[main error] [safe-phrase] Tier 3 refused: Windows-protected storage (safeStorage) is not available',
  '[quick-links-ui] operation=list result=ok count=3',
  '[brain] REFUSED: the PRs ready to merge could not be read from GitHub (network-error)',
  '[resume] 1 Claude pane(s) were open when Mako last closed; offering Resume or Start fresh',
];
check('lines that are not about a saved file don\'t count', unreadable(good.join('\n')).length === 0, unreadable(good.join('\n')));

check('the planted run is right when exactly the named checks fail', plantedProblem(PLANTED.slice().reverse(), PLANTED) === null);
check('planted damage nobody noticed is named', plantedProblem(PLANTED.slice(1), PLANTED) === `not noticed: ${PLANTED[0]}`);
check('a check that failed though nothing was planted for it is named', plantedProblem([...PLANTED, 'save'], PLANTED) === 'also failed: save');
check('there is a real run, a planted run and one of this version\'s own clicks', SCENARIOS.map((s) => s.id).join() === 'update-profile,update-profile-planted,update-profile-clicks');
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
// Linked, so this checkout is reached under another name and needs no installed packages of its own.
const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'update-profile-'));
try {
  fs.symlinkSync(__dirname, path.join(linked, 'app'), 'junction');
  const has = fs.existsSync(path.join(__dirname, 'node_modules', 'electron'));
  const said = why(linked);
  check(`this very checkout is refused, under another name too${has ? '' : ' (NOT REACHED: Electron is not installed here)'}`, has ? /names this checkout itself/.test(said || '') : /electron is missing/.test(said || ''), said);
} finally { fs.rmSync(path.join(linked, 'app'), { recursive: false, force: true }); fs.rmdirSync(linked); }

const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'update-profile.yml'), 'utf8');
check('CI runs it on every pull request, on Windows, every run', /^ {2}pull_request:/m.test(yml) && /runs-on: windows-latest/.test(yml) && /run: node e2e\/update-profile\.js --old \.\.\/\.\.\/old-mako --artifacts e2e-artifacts\r?$/m.test(yml));
check('against the commit just before it', /fetch-depth: 2\r?$/m.test(yml) && /git worktree add --detach \.\.\/old-mako 'HEAD\^1'\r?$/m.test(yml));
check('and no step may fail quietly, and it can only read', !/continue-on-error/.test(yml) && /^permissions:\r?\n {2}contents: read\r?$/m.test(yml) && !/secrets\./.test(yml));

if (passed + failed !== WANT) process.stdout.write(`expected ${WANT} checks, ran ${passed + failed}\n`);
// The summary comes last: test-summary-formats.test.js counts a suite by its last such line.
process.stdout.write(`\ne2e-update-profile: ${passed} passed, ${failed} failed\n`);
if (failed || passed !== WANT) process.exit(1);
