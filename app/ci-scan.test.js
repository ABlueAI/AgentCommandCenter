'use strict';
// Run: node app/ci-scan.test.js
//
// S88: the CI scanner's own logic (scripts/ci-scan.js) and its workflow (.github/workflows/scan.yml).
// The outside tools run only in that workflow, each on a planted bad case first. Here: a broken scan
// is never read as a pass, a match is never printed, and the pins and the read-only token stay.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const scan = require('../scripts/ci-scan.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const throws = (fn, want) => { try { fn(); return false; } catch (e) { return want.test(e.message); } };
const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n');
const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr });

process.stdout.write('\na scan that did not finish is never a pass\n');
for (const [tool, clean, found, broken] of [['zizmor', 0, 14, [1, 2, 3, 10]], ['gitleaks', 0, 42, [1, 2]], ['osv', 0, 1, [127, 128, 130]]]) {
  const e = scan.EXITS[tool];
  assert(scan.verdict(tool, r(clean), e) === 'clean' && scan.verdict(tool, r(found), e) === 'found', `${tool}: ${clean} is clean, ${found} is found`);
  assert(broken.every((s) => throws(() => scan.verdict(tool, r(s, '', 'why'), e), /did not finish its scan[\s\S]*why/)), `${tool}: ${broken.join(', ')} stop the check, with the tool's words`);
}
assert(scan.signatureVerdict(r(0, '203 packages have verified registry signatures')) === 'clean', 'npm: verified is clean');
assert(scan.signatureVerdict(r(1, '1 package has an invalid registry signature:')) === 'found'
  && scan.signatureVerdict(r(1, '2 packages have missing registry signatures but the registry is providing signing keys:')) === 'found', 'npm: an invalid or a missing signature is found');
assert(throws(() => scan.signatureVerdict(r(1, '', 'npm error Failed to download')), /did not finish[\s\S]*Failed to download/)
  && throws(() => scan.signatureVerdict(r(0, '')), /did not finish/), 'npm: an error of its own, or an empty answer, stops the check');

process.stdout.write('\nsecrets\n');
const token = scan.madeUpToken();
assert(/^ghp_[A-Za-z0-9]{36}$/.test(token) && token !== scan.madeUpToken(), 'the planted token has GitHub\'s shape and is new each time');
const lines = scan.leakLines(JSON.stringify([
  { RuleID: 'github-pat', File: 'a.js', StartLine: 3, Commit: 'abcdef0123456789', Match: `x = ${token}`, Secret: token, Message: token },
  { RuleID: 'jwt', File: '', StartLine: 9, Secret: token },
]));
assert(lines.join('|') === 'github-pat: a.js line 3, commit abcdef01|jwt: (the change as a whole) line 9', 'a finding shows its kind, file, line and commit, never the match');
const sha = 'a'.repeat(40);
assert(scan.commitRange(sha) === `${sha}..HEAD` && ['', undefined, '0'.repeat(40), 'main', '--all', `${sha} --all`].every((b) => throws(() => scan.commitRange(b), /SCAN_BASE/)), 'only a full commit id is taken as the place to scan from');

process.stdout.write('\nplanted cases\n');
const sig = (v) => ({ dist: { integrity: v, signatures: [{ sig: `sig-${v}` }] } });
const swapped = scan.swapSignature({ versions: { '1.0.0': sig('1'), '2.0.0': sig('2') } }, '2.0.0');
assert(swapped.versions['2.0.0'].dist.signatures[0].sig === 'sig-1' && swapped.versions['2.0.0'].dist.integrity === '2', 'the planted answer has another version\'s signature on the package');
assert(throws(() => scan.swapSignature({ versions: { '2.0.0': sig('2') } }, '2.0.0'), /no second signed version/), 'and says so when it has none to use');
assert(JSON.parse(scan.plantedLock('minimist', '1.2.5')).packages['node_modules/minimist'].version === '1.2.5' && /pull_request_target[\s\S]*github\.event\.pull_request\.title/.test(scan.PLANTED_WORKFLOW), 'an old package with a known fault, and a workflow that runs a PR title');
const none = spawnSync(process.execPath, [path.join(root, 'scripts', 'ci-scan.js'), 'constructor'], { encoding: 'utf8' });
assert(none.status === 2 && /usage/.test(none.stderr), 'an unknown check is refused');

process.stdout.write('\nthe workflow\n');
const yml = read('.github', 'workflows', 'scan.yml');
for (const name of ['zizmor', 'gitleaks', 'osv', 'signatures']) assert(yml.split('\n').filter((l) => l.trim() === `run: node scripts/ci-scan.js ${name}`).length === 1, `it runs ${name} once`);
assert(/^permissions:\n  contents: read\n/m.test(yml) && (yml.match(/permissions:/g) || []).length === 1 && !/secrets\.|github\.token|GITHUB_TOKEN/.test(yml), 'read-only, with no secret and no token handed to a tool');
assert(!/continue-on-error|\|\| true/.test(yml), 'no step hides a failure');
assert(/go install github\.com\/zricethezav\/gitleaks\/v8@[0-9a-f]{40} /.test(yml) && /go install github\.com\/google\/osv-scanner\/v2\/cmd\/osv-scanner@[0-9a-f]{40} /.test(yml)
  && (yml.match(/go version -m "\$bin\/[a-z-]+" \| grep -F 'h1:[A-Za-z0-9+/]{43}='/g) || []).length === 2 && /set -euo pipefail/.test(yml), 'both Go tools are built from a commit id and checked against their pinned sum');
assert(/zizmor==[\d.]+ --hash=sha256:[0-9a-f]{64}/.test(yml) && /--require-hashes/.test(yml), 'zizmor is pinned by its hash');
const record = read('docs', 'decisions', 'OSS-ci-scanner.md');
const pins = [...yml.matchAll(/\b[0-9a-f]{64}\b|h1:[A-Za-z0-9+/]{43}=|(?<=go install \S+@)[0-9a-f]{40}/g)].map((m) => m[0]);
assert(pins.length === 5 && pins.every((p) => record.includes(p)), `each pin is the one its record gives (${pins.length})`);

process.stdout.write('\nadvisories left out\n');
const entries = read('.github', 'osv-scanner.toml').split('[[PackageOverrides]]').slice(1);
const lock = JSON.parse(read('app', 'package-lock.json'));
assert(entries.length > 0 && !/IgnoredVulns/.test(read('.github', 'osv-scanner.toml')), `each is one package (${entries.length})`);
for (const entry of entries) {
  const get = (key) => (new RegExp(`^${key} = "?([^"\\n]+)"?$`, 'm').exec(entry) || [])[1];
  const name = get('name');
  const held = Object.entries(lock.packages).filter(([k]) => k.endsWith(`node_modules/${name}`)).map(([, p]) => p.version);
  assert(held.includes(get('version')) && /^\d{4}-\d{2}-\d{2}$/.test(get('effectiveUntil')) && (get('reason') || '').length > 40, `${name} ${get('version')}: the version in use, an end date and a reason`);
}

process.stdout.write(`\nci-scan: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
