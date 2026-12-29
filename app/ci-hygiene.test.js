'use strict';
// Run: node app/ci-hygiene.test.js
//
// Session S02 (CI and dependency hygiene) pins, so they can't quietly slip back:
//   1. Every GitHub Action a workflow uses is pinned to a full 40-character commit SHA, with its
//      release tag in a trailing comment. A tag like `@v5` can be moved by whoever controls the
//      action's repository; a commit SHA can't.
//   2. The CI job names stay the two required status checks on `main` (ruleset protect-main). A
//      renamed job would leave the required check waiting forever and block every merge.
//   3. The packages `npm audit fix` patched in S02 stay at or above their fixed versions in the
//      lockfile (docs/DEPENDENCY-ADVISORIES.md lists each advisory and why the rest remain).
//   4. `allowScripts` in app/package.json (npm 11's install-script approval, issue #210) names
//      exactly the three reviewed versions, and exactly the lockfile packages that declare an
//      install script, so a dependency bump can't leave a script blocked on Node 26 while CI
//      (Node 22, which ignores the field) stays green.
//   5. `npm test` invokes the discovery runner directly so its exit code reaches CI.

const fs = require('fs');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const { isDeepStrictEqual } = require('node:util');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const repoRoot = path.join(__dirname, '..');
const workflowsDir = path.join(repoRoot, '.github', 'workflows');

process.stdout.write('\nworkflow actions are pinned to commit SHAs\n');
const PINNED = /^\s*(?:-\s*)?uses:\s*[A-Za-z0-9_.-]+\/[A-Za-z0-9_.\/-]+@[0-9a-f]{40}\s+#\s*v\d+(?:\.\d+){0,2}\s*$/;
const workflowFiles = fs.readdirSync(workflowsDir).filter((f) => /\.ya?ml$/.test(f));
assert(workflowFiles.includes('ci.yml') && workflowFiles.includes('merge-audit.yml'),
  `found the workflows (${workflowFiles.join(', ')})`);
let usesCount = 0;
for (const file of workflowFiles) {
  const lines = fs.readFileSync(path.join(workflowsDir, file), 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!/^\s*(?:-\s*)?uses:/.test(line)) return;
    usesCount++;
    assert(PINNED.test(line), `${file}:${i + 1} pins a commit SHA with a tag comment (${line.trim()})`);
  });
}
assert(usesCount >= 5, `every uses: line was checked (${usesCount} found, at least 5 expected)`);

process.stdout.write('\nCI job names match the required checks on main\n');
const ci = fs.readFileSync(path.join(workflowsDir, 'ci.yml'), 'utf8');
// Anchored to the job key, so a step that happens to carry the same text can't stand in for it.
for (const [job, check] of [['app', 'App tests (Windows)'], ['pester', 'PowerShell tests (Windows)']]) {
  assert(new RegExp(`^  ${job}:\\r?\\n    name: ${check.replace(/[()]/g, '\\$&')}\\s*$`, 'm').test(ci),
    `ci.yml job "${job}" is named "${check}"`);
}

// The e2e job keeps its screenshots and reports only when an earlier step of the job failed (Blue,
// 2026-12-23: "yes, only save failures"), for 14 days, as the last step of the job, with no
// permission added (the workflow stays contents: read). A missing folder is a warning, so a job that
// failed before any picture was written shows only its real red step.
process.stdout.write('\nthe e2e job keeps its pictures only when a step failed\n');
{
  const e2eJob = (ci.split(/^  e2e:\s*$/m)[1] || '').split(/^  [a-z][\w-]*:\s*$/m)[0];
  const up = e2eJob.split(/^      - name: Keep the e2e pictures and reports\s*$/m)[1] || '';
  const conds = [...up.matchAll(/^        if:\s*(.*?)\s*$/gm)].map((m) => m[1]);
  assert(conds.length === 1 && conds[0] === '${{ failure() }}',
    `the upload runs only when an earlier step failed: one "if: \${{ failure() }}" (found ${JSON.stringify(conds)})`);
  assert(!/always\(\)|success\(\)|cancelled\(\)|\|\||!\s*failure/.test(conds.join(' ')),
    'the upload never runs after a pass (no always(), success(), cancelled(), "||" or negated failure())');
  assert(/^        uses: actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7\.0\.2\s*$/m.test(up),
    'the e2e job uploads with actions/upload-artifact pinned by the same SHA');
  assert(/^          path: app\/e2e-artifacts\/\s*$/m.test(up) && /^          retention-days: 14\s*$/m.test(up),
    'it uploads app/e2e-artifacts/ (where every e2e step writes) and keeps it 14 days');
  assert(/^          name: e2e-artifacts\s*$/m.test(up) && /^          if-no-files-found: warn\s*$/m.test(up),
    'the artifact is named e2e-artifacts, and a missing folder is a warning, not a second red step');
  assert(!/^      - /m.test(up.split(/\r?\n/).slice(1).join('\n')), 'the upload is the e2e job\'s last step, after every step that writes pictures');
  assert(!/^\s*permissions:/m.test(e2eJob) && /^permissions:\r?\n  contents: read\s*$/m.test(ci), 'no permission is added: the workflow stays contents: read');
}

const appJob = ci.split(/^  pester:\s*$/m)[0];
const pesterJob = ci.slice(appJob.length);
const pesterRunner = fs.readFileSync(path.join(repoRoot, 'scripts', 'run-pester.ps1'), 'utf8');

process.stdout.write('\nWindows CI runs the real FFmpeg fixture\n');
assert(/^      - name: Install pinned FFmpeg\r?\n[\s\S]+?GITHUB_PATH[\s\S]+?^      - name: npm test\r?\n(?:        .*\r?\n)*?          MAKO_REQUIRE_FFMPEG: '1'$/m.test(appJob),
  'the app job installs FFmpeg on PATH before requiring the real FFmpeg test');
const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-ci-empty-path-'));
try {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
  const result = spawnSync(process.execPath, [
    '--test', '--test-name-pattern=^real FFmpeg:', path.join(__dirname, 'claude-video-scout.test.js'),
  ], { cwd: emptyPath, env: { ...env, PATH: emptyPath, MAKO_REQUIRE_FFMPEG: '1' }, encoding: 'utf8', timeout: 15_000 });
  const seen = result.error ? `spawn error: ${result.error.message}`
    : `status ${result.status}; stdout ends: ${String(result.stdout).slice(-300)}; stderr ends: ${String(result.stderr).slice(-300)}`;
  assert(!result.error && result.status === 1 && /FFmpeg coverage required: ffmpeg could not run/.test(result.stdout),
    `the real FFmpeg test exits nonzero with an actionable error when CI cannot run ffmpeg (${seen})`);
} finally {
  fs.rmSync(emptyPath, { recursive: true });
}

process.stdout.write('\nWindows CI provisions an exact Pester version\n');
assert(/^    runs-on: windows-\d{4}$/m.test(pesterJob) &&
  /Install pinned Pester/.test(pesterJob) && /Import-Module[^\r\n]+-RequiredVersion/.test(pesterRunner),
  'the PowerShell job names its Windows image and provisions and imports pinned Pester');
assert(/^\$pesterVersion = '3\.4\.0'$/m.test(pesterRunner) &&
  /Import-Module -Name \$PesterModulePath -RequiredVersion \$pesterVersion -ErrorAction Stop/.test(pesterRunner),
  'run-pester.ps1 imports exactly Pester 3.4.0 from the path it is given, refusing on failure');
assert(/run-pester\.ps1 -PesterModulePath \$env:MAKO_CI_PESTER_MODULE/.test(pesterJob) &&
  /if \(-not \$env:MAKO_CI_PESTER_MODULE\) \{ throw /.test(pesterJob),
  'the PowerShell job runs the gate on the provisioned Pester and refuses if it is missing');
// Issue #509: run one after another, the suites outran the job's 30 minutes on slower runners. The
// runner, not ci.yml, sets the CI default (the agent token can't change workflow files), so the
// job must not override it, and its limit stays 30 minutes.
assert(/\[int\]\$ThrottleLimit =\s*\$\(if \(\$env:GITHUB_ACTIONS -eq 'true' -and \$env:MAKO_RUN_PESTER_SUITE_PROCESS -ne '1'\) \{ 4 \} else \{ 1 \}\),/.test(pesterRunner),
  'run-pester.ps1 defaults -ThrottleLimit to 4 on GitHub Actions, outside a suite\'s own process');
assert(!/-ThrottleLimit|MAKO_RUN_PESTER_SUITE_PROCESS/.test(pesterJob),
  'the PowerShell job overrides neither -ThrottleLimit nor the suite-process marker');
assert(/^  pester:\r?\n    name: [^\r\n]+\r?\n    runs-on: [^\r\n]+\r?\n    timeout-minutes: 30\r?$/m.test(ci),
  'the PowerShell job keeps its 30-minute limit');

// Each download CI executes is pinned to an exact source and checked against a SHA-256 before use
// (docs/decisions/OSS-ci-tools.md), so a later edit can't drop the check and stay green. The one exception
// is Playwright's Chromium in the page-reader job: Playwright picks and downloads the build its
// lockfile-pinned version names, with no hash to check (the same record says why that is accepted).
process.stdout.write('\nCI downloads are pinned and hash-checked\n');
function downloadStep(job, name) {
  const m = job.match(new RegExp(`^      - name: ${name}\\r?\\n[\\s\\S]*?(?=^      - |(?![\\s\\S]))`, 'm'));
  return m ? m[0] : '';
}
for (const [job, name, source] of [
  [appJob, 'Install pinned FFmpeg', /\$version = '8\.1\.1'[\s\S]+https:\/\/github\.com\/GyanD\/codexffmpeg\/releases\/download\/\$version\/\$build\.zip/],
  [pesterJob, 'Install pinned Pester', /\$commit = 'd656dc7a5f737f9e217161f9d0c6fcfab4ab3f2e'[\s\S]+https:\/\/codeload\.github\.com\/pester\/Pester\/zip\/\$commit/],
]) {
  const step = downloadStep(job, name);
  assert(step && source.test(step), `${name}: downloads from its pinned source`);
  assert(/^\s+\$sha256 = '[0-9A-F]{64}'$/m.test(step) &&
    /if \(\(Get-FileHash -LiteralPath \$archive -Algorithm SHA256\)\.Hash -ne \$sha256\) \{\r?\n\s+throw /.test(step) &&
    step.indexOf('Get-FileHash') < step.indexOf('Expand-Archive'),
    `${name}: checks the archive's SHA-256 and throws on a mismatch before extracting it`);
}

process.stdout.write('\nApp CI fetches only the fixed Quick Links baseline\n');
const quickLinksTest = fs.readFileSync(path.join(__dirname, 'quick-links-integration.test.js'), 'utf8');
const baseline = quickLinksTest.match(/^const BASE = '([0-9a-f]{40})';$/m)?.[1];
assert(baseline && /^          fetch-depth: 1$/m.test(appJob) &&
  appJob.includes(`git fetch --no-tags --depth=1 origin ${baseline}`) &&
  appJob.indexOf('git fetch --no-tags') < appJob.indexOf('- name: npm test'),
  'the app job shallow-fetches the same baseline commit the integration test reads');

process.stdout.write('\nPowerShell CI measures each suite\n');
assert(/foreach \(\$suite in \$suites\)/.test(pesterRunner) &&
  /\[System\.Diagnostics\.Stopwatch\]::StartNew\(\)/.test(pesterRunner) &&
  /Invoke-Pester -Path \$suite\.FullName -PassThru/.test(pesterRunner) && /Elapsed\.TotalSeconds/.test(pesterRunner),
  'the Pester runner times individual discovered suites, including setup outside It blocks');

process.stdout.write('\naudited packages stay at or above their fixed versions\n');
const lock = JSON.parse(fs.readFileSync(path.join(__dirname, 'package-lock.json'), 'utf8'));
function atLeast(version, floor) {
  const a = version.split(/[.-]/).slice(0, 3).map(Number);
  const b = floor.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}
const FLOORS = {
  electron: '42.11.16', // GHSA-jr5w-w6x2-84p9: compromised eMudhra intermediate certificates
  undici: '7.29.1',     // fifteen advisories in 7.x: fixed in 7.29.1
  tar: '7.5.21',        // GHSA-r292-9mhp-454m: affects <= 7.5.20
  protobufjs: '7.6.5',  // GHSA-j3f2-48v5-ccww: affects 7.5.0 to 7.6.4
  semver: '7.8.6',      // GHSA-rfgr-cjwv-66j6: affects 7.0.0 to 7.8.5 (issue #807)
};
for (const [name, floor] of Object.entries(FLOORS)) {
  const entry = lock.packages[`node_modules/${name}`];
  const version = entry && entry.version;
  assert(typeof version === 'string' && atLeast(version, floor), `${name} ${version} >= ${floor}`);
}
assert(!atLeast('7.6.4', '7.6.5') && atLeast('42.11.15', '42.10.0') && !atLeast('42.9.3', '42.10.0'),
  'the version comparison orders patch and minor numbers numerically');

process.stdout.write('\nnpm allows install scripts only for the reviewed dependency versions\n');
const { allowScripts, scripts } = require('./package.json');
assert(isDeepStrictEqual(allowScripts, {
  'onnxruntime-node@1.21.0': true,
  'protobufjs@7.6.6': true,
  'sharp@0.34.5': true,
}), `allowScripts is exactly the three reviewed versions (${JSON.stringify(allowScripts)})`);
const withScripts = Object.entries(lock.packages)
  .filter(([key, entry]) => key !== '' && entry && entry.hasInstallScript === true)
  .map(([key, entry]) => `${key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)}@${entry.version}`)
  .sort();
const allowed = Object.keys(allowScripts || {}).sort();
assert(withScripts.length >= 3, `the lockfile walk found the install-script packages (${withScripts.length} found, at least 3 expected)`);
assert(isDeepStrictEqual(withScripts, allowed),
  `allowScripts matches every lockfile package with an install script (lockfile: ${withScripts.join(', ')}; allowScripts: ${allowed.join(', ')})`);
assert(Object.values(allowScripts || {}).length > 0 && Object.values(allowScripts || {}).every((v) => v === true),
  'every allowScripts entry is true');

assert(scripts && scripts.test === 'node run-tests.js',
  'npm test invokes the discovery runner directly and propagates its exit code');

// Several merges within minutes must each get a CI run on main, so a red main shows which one broke
// it: only pull request runs cancel, and a run on main has its commit in its group's name.
{
  const block = (ci.match(/^concurrency:\r?\n((?:[ \t]+.*\r?\n)+)/m) || [])[1] || '';
  assert(/cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/.test(block),
    'ci.yml cancels only pull request runs, never a run on main');
  assert(/group: ci-\$\{\{ github\.ref \}\}\$\{\{ github\.event_name != 'pull_request' && format\('-\{0\}', github\.sha\) \|\| '' \}\}/.test(block),
    'ci.yml puts the commit in the group name for runs that are not pull requests, so a waiting run on main is not dropped');
  assert(!/cancel-in-progress: true/.test(block), 'ci.yml no longer cancels every run in its group');
}

process.stdout.write(`\nci-hygiene: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
