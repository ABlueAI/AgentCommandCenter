'use strict';
// Run: node scripts/ci-scan.js <zizmor|gitleaks|osv|signatures|history>
//
// S88, the CI scanner (.github/workflows/scan.yml). Each check first scans a planted bad case it
// makes in a temporary folder and must find it, then scans this repository and must find nothing.
// A tool that can't start, or ends in a way it doesn't use for "clean" or "found", fails the check.
// gitleaks' matches are never printed: only the rule, the file, the line and the commit.
// `history` is the full-history secret scan, by hand only: it prints counts per rule and file.
// Tools, pins and reasons: docs/decisions/OSS-ci-scanner.md. Tests: app/ci-scan.test.js.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(cmd, args, { cwd = ROOT, input, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.stdin.on('error', () => {}); // the tool closed its input early; its exit code says why
    child.on('error', (e) => reject(new Error(`${cmd} could not start: ${e.message}`)));
    child.on('close', (status, signal) => {
      if (signal) { reject(new Error(`${cmd} was stopped (${signal})`)); return; }
      resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
    child.stdin.end(input);
  });
}

async function git(args, cwd = ROOT) {
  const r = await run('git', args, { cwd });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed (${r.status}): ${r.stderr.trim()}`);
  return r.stdout;
}

// "clean" or "found"; anything else is a broken scan, never a pass.
function verdict(tool, result, { clean, found }) {
  if (clean.includes(result.status)) return 'clean';
  if (found.includes(result.status)) return 'found';
  throw new Error(`${tool} did not finish its scan (exit ${result.status}):\n${result.stdout}\n${result.stderr}`);
}

const EXITS = {
  zizmor: { clean: [0], found: [11, 12, 13, 14] }, // 11 to 14: the highest finding's severity
  gitleaks: { clean: [0], found: [42] }, // 42 is ours (--exit-code): its own errors end with 1
  osv: { clean: [0], found: [1] }, // 127 a failure, 128 no packages
};

// ---- zizmor -----------------------------------------------------------------------------------
const PLANTED_WORKFLOW = `name: planted
on: pull_request_target
jobs:
  bad:
    runs-on: ubuntu-latest
    steps:
      - run: echo "\${{ github.event.pull_request.title }}"
`;

const zizmorArgs = (dir) => ['--offline', '--no-progress', '--color=never', dir];

async function zizmor(tmp) {
  const dir = path.join(tmp, '.github', 'workflows');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'planted.yml'), PLANTED_WORKFLOW);
  const bad = await run('zizmor', zizmorArgs(dir));
  const planted = verdict('zizmor', bad, EXITS.zizmor) === 'found' && /template-injection/.test(bad.stdout);
  const real = await run('zizmor', zizmorArgs(path.join('.github', 'workflows')));
  return { planted, clean: verdict('zizmor', real, EXITS.zizmor) === 'clean', report: real.stdout };
}

// ---- gitleaks ---------------------------------------------------------------------------------
// Never a match, not even a redacted one.
function leakLines(json) {
  return JSON.parse(json || '[]').map((f) => `${f.RuleID}: ${f.File || '(the change as a whole)'} line ${f.StartLine}${f.Commit ? `, commit ${f.Commit.slice(0, 8)}` : ''}`);
}

async function leaks(args, tmp, { cwd, input } = {}) {
  const report = path.join(tmp, `gitleaks-${crypto.randomUUID()}.json`);
  const r = await run('gitleaks', [...args, '--redact=100', '--no-banner', '--log-level=error', '--exit-code=42', '--report-format=json', `--report-path=${report}`], { cwd, input });
  const found = verdict('gitleaks', r, EXITS.gitleaks) === 'found';
  const lines = leakLines(fs.readFileSync(report, 'utf8'));
  if (found !== lines.length > 0) throw new Error(`gitleaks' exit code (${r.status}) and its report (${lines.length} findings) disagree`);
  return lines;
}

// A made-up GitHub token, new on every run, so no secret-shaped text sits in this file.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const madeUpToken = () => `ghp_${Array.from({ length: 36 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('')}`;

function scanBase(base) {
  if (!/^[0-9a-f]{40}$/.test(base || '') || /^0+$/.test(base)) throw new Error(`SCAN_BASE must be the commit to scan from, got "${base || ''}"`);
  return base;
}

async function gitleaks(tmp) {
  const repo = path.join(tmp, 'planted');
  fs.mkdirSync(repo);
  await git(['init', '-q'], repo);
  fs.writeFileSync(path.join(repo, 'config.js'), `const token = '${madeUpToken()}';\n`);
  await git(['add', '.'], repo);
  await git(['-c', 'user.name=scan', '-c', 'user.email=scan@invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'planted'], repo);
  // A commit scan, and the change as a whole (as below): each must find it.
  const inCommit = await leaks(['git', '.'], tmp, { cwd: repo });
  const inChange = await leaks(['stdin'], tmp, { input: await git(['show', 'HEAD'], repo) });
  const planted = [inCommit, inChange].every((l) => l.some((x) => x.startsWith('github-pat:')));

  const base = scanBase(process.env.SCAN_BASE);
  const range = `${base}..HEAD`;
  const count = Number(await git(['rev-list', '--count', range]));
  const lines = await leaks(['git', `--log-opts=${range}`, '.'], tmp);
  // The commit scan skips what a merge commit itself changed (a conflict's resolution).
  lines.push(...await leaks(['stdin'], tmp, { input: await git(['diff', '--no-ext-diff', `${base}...HEAD`]) }));
  return { planted, clean: lines.length === 0, report: `${count} commits and their whole change scanned.\n${lines.join('\n')}` };
}

async function history(tmp) {
  if ((await git(['rev-parse', '--is-shallow-repository'])).trim() === 'true') throw new Error('this clone holds only part of the history (git fetch --unshallow)');
  const counts = new Map();
  for (const line of await leaks(['git', '--log-opts=--all', '.'], tmp)) {
    const key = line.replace(/ line \d+.*$/, '');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return { planted: true, clean: true, report: [...counts].map(([k, n]) => `${n} x ${k}`).join('\n') || 'nothing found' };
}

// ---- osv-scanner ------------------------------------------------------------------------------
const plantedLock = (name, version) => JSON.stringify({
  name: 'planted', version: '1.0.0', lockfileVersion: 3, requires: true,
  packages: { '': { name: 'planted', version: '1.0.0', dependencies: { [name]: version } }, [`node_modules/${name}`]: { version, resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` } },
});

const osvArgs = (lock) => ['scan', 'source', '--offline-vulnerabilities', '--download-offline-databases', `--config=${path.join(ROOT, '.github', 'osv-scanner.toml')}`, '-L', lock];

async function osv(tmp) {
  const lock = path.join(tmp, 'package-lock.json');
  fs.writeFileSync(lock, plantedLock('minimist', '1.2.5'));
  const bad = await run('osv-scanner', osvArgs(lock));
  const planted = verdict('osv-scanner', bad, EXITS.osv) === 'found' && /GHSA-xvch-5gv4-984h/.test(bad.stdout);
  const real = await run('osv-scanner', osvArgs(path.join(ROOT, 'app', 'package-lock.json')));
  return { planted, clean: verdict('osv-scanner', real, EXITS.osv) === 'clean', report: `${real.stdout}\n${real.stderr}` };
}

// ---- npm audit signatures ---------------------------------------------------------------------
// The registry's own answer for one package, with another version's signature on it.
function swapSignature(packument, version) {
  const other = Object.keys(packument.versions).find((v) => v !== version && packument.versions[v].dist.signatures?.length);
  if (!other || !packument.versions[version]) throw new Error('the registry gave no second signed version to plant with');
  packument.versions[version].dist.signatures = packument.versions[other].dist.signatures;
  return packument;
}

// npm ends with 1 both for a bad signature and for any error of its own, so its words decide.
function signatureVerdict(r) {
  if (r.status !== 0 && /(?:invalid|missing) registry signature/.test(r.stdout)) return 'found';
  if (r.status === 0 && /verified registry signature/.test(r.stdout)) return 'clean';
  throw new Error(`npm audit signatures did not finish its check (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
}

// The planted case needs no server (app/no-network-listener.test.js): npm's own download cache, in the
// temporary folder, gets the registry's answer back with the wrong signature on it.
async function plantInCache(cacheDir, name, version) {
  const globalRoot = await run(NPM, ['root', '-g']);
  const cacache = require(path.join(globalRoot.stdout.trim(), 'npm', 'node_modules', 'cacache'));
  const dir = path.join(cacheDir, '_cacache');
  const key = `make-fetch-happen:request-cache:https://registry.npmjs.org/${name}`;
  const { data, metadata } = await cacache.get(dir, key);
  await cacache.put(dir, key, JSON.stringify(swapSignature(JSON.parse(data), version)), { metadata });
}

async function signatures(tmp) {
  const project = path.join(tmp, 'signed');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'planted', version: '1.0.0', dependencies: { ms: '2.1.3' } }));
  const cacheDir = path.join(tmp, 'npm-cache');
  const cache = `--cache=${cacheDir}`;
  const install = await run(NPM, ['install', '--ignore-scripts', '--no-audit', '--no-fund', cache], { cwd: project });
  if (install.status !== 0) throw new Error(`npm could not install the package to plant with:\n${install.stderr}`);
  await plantInCache(cacheDir, 'ms', '2.1.3');
  const bad = await run(NPM, ['audit', 'signatures', '--prefer-offline', cache], { cwd: project });
  const real = await run(NPM, ['audit', 'signatures'], { cwd: path.join(ROOT, 'app') });
  return { planted: signatureVerdict(bad) === 'found', clean: signatureVerdict(real) === 'clean', report: real.stdout };
}

const CHECKS = { zizmor, gitleaks, osv, signatures, history };

async function main(name) {
  if (!Object.hasOwn(CHECKS, name || '')) throw new Error(`usage: node scripts/ci-scan.js <${Object.keys(CHECKS).join('|')}>`);
  const started = Date.now();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-ci-scan-'));
  try {
    const { planted, clean, report } = await CHECKS[name](tmp);
    console.log(report.trim());
    if (!planted) console.error(`${name}: FAILED: it did not find the planted bad case, so its answer can't be trusted.`);
    if (!clean) console.error(`${name}: FAILED: it found something (above).`);
    if (planted && clean) console.log(`${name}: ${name === 'history' ? 'done' : 'the planted bad case was found, and this repository is clean'} (${Math.round((Date.now() - started) / 1000)} s)`);
    return planted && clean ? 0 : 1;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

if (require.main === module) {
  main(process.argv[2]).then((code) => { process.exitCode = code; }, (e) => { console.error(`FAILED: ${e.message}`); process.exitCode = 2; });
}
module.exports = { verdict, EXITS, leakLines, madeUpToken, scanBase, plantedLock, swapSignature, signatureVerdict, PLANTED_WORKFLOW, CHECKS };
