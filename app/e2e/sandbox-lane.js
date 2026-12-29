'use strict';
// Run (on the host, H1, never inside the sandbox), from a clean clone of origin/main with `npm ci`
// done in its app folder:
//   node app/e2e/sandbox-lane.js prepare --ref <origin branch or commit> --lane <empty dir> [--node <dir>] [--git <dir>]
//   node app/e2e/sandbox-lane.js report --lane <dir>
//
// S74 (b), part 1: the sandboxed test lane's runner (docs/PLAN-1.1.md, "S74 details"). For what
// GitHub's runners can't do, the lane runs Mako's checks inside Windows Sandbox: a throwaway Windows
// that is discarded, with its `WDAGUtilityAccount` user, when it closes (Microsoft's Windows Sandbox
// documentation). This part proves the lane itself, the design's step (1): the existing E2E checks
// (S72's first-window smoke and S74 (a)'s cut-check scenarios) run inside the sandbox, a planted
// failure is shown failing, and a report comes back for the agent account to post on the PR. The
// later parts (a recorded phrase through the real Whisper model, the real microphone, real hooks and
// H1's scheduled tasks) build on it; each needs a step of Blue's first (the design's "Stops for Blue").
//
// `prepare` writes, into an empty lane folder:
//   mako-lane.wsb    the sandbox's configuration (buildWsb below): main's installed app\node_modules,
//                    Node, Git and the lane's `in` folder are mapped READ-ONLY; only the lane's `out`
//                    folder is writable; networking, the microphone, the camera, the clipboard and
//                    printers are off; the logon command runs lane-run.ps1 and nothing else.
//   in\lane-run.ps1  the script the sandbox runs at logon (copied from sandbox-lane-run.ps1 here).
//                    It refuses unless it runs as WDAGUtilityAccount, so it never runs on Blue's own
//                    Windows account or any other real one.
//   in\repo.bundle   the commit under test and its history, made with `git bundle`, which runs none
//                    of the commit's code. The sandbox fetches it into a new repository and checks the
//                    commit out there, so git itself confirms which commit runs.
//   in\lane-input.json  what was asked: the commit, the branch it is on, and when.
//   out\             empty; the sandbox writes lane-report.json and the E2E reports here.
// None of the tested branch's code runs on the host: `prepare`, the .wsb and the logon script come
// from this clone, which must be a clean checkout of origin/main; the tested commit reaches the
// sandbox only as git objects; and the sandbox uses main's own installed node_modules, so nobody runs
// `npm ci` for the tested commit. That is why its app/package.json and app/package-lock.json must
// match main's: a commit that changes its dependencies can't be tested with main's modules. It also
// refuses code it can't trust: origin must be this repository, its fetch setting must be the default
// (so refs/remotes/origin/* holds origin's branches only, never a fork PR's refs/pull/N/head), and
// the commit must be on one of origin's own branches.
//
// Starting the sandbox (`WindowsSandbox.exe <lane>\mako-lane.wsb`) is left to whoever runs the lane
// on H1: Windows Sandbox must be turned on there first, a step on Blue's PC, so `prepare` only prints
// the command. `report` reads the results once the sandbox has closed and prints the PR comment; it
// exits 0 only when every check passed, the planted failure failed, no scenario was skipped and the
// commit that ran is the commit that was asked for.
//
// Failing visibly (AGENTS.md "Failures refuse visibly"): every refusal names its reason and exits
// non-zero; a missing or unreadable report is a failure, never a pass.

const fs = require('fs');
const path = require('path');
// Programs start through Mako's shared process boundary (absolute .exe, no shell), as the app's do.
const helpers = require('../helper-programs.js');

const REPO_SLUG = 'ABlueAI/AgentCommandCenter';
// Paths inside the sandbox. Windows Sandbox maps each host folder to the SandboxFolder given.
const SANDBOX = {
  // Not mapped: the script makes it inside the sandbox from in\repo.bundle.
  repo: 'C:\\lane\\repo',
  // main's modules are mapped straight to the tested app's node_modules, a folder of that name, so
  // Node finds the packages npm hoisted next to each other (a junction to another folder name breaks
  // that: Node resolves the junction's real path). No tracked file sits there, so git init and the
  // checkout of in\repo.bundle still work around it.
  modules: 'C:\\lane\\repo\\app\\node_modules',
  // Node and Git go where Mako's helper-programs.js looks for them (it never reads PATH), so Mako
  // and the cut checks find them inside the sandbox as on a PC.
  node: 'C:\\Program Files\\nodejs',
  git: 'C:\\Program Files\\Git',
  input: 'C:\\lane\\in',
  output: 'C:\\lane\\out',
};
const RUN_SCRIPT = 'lane-run.ps1';
const INPUT_FILE = 'lane-input.json';
const BUNDLE_FILE = 'repo.bundle';
const REPORT_FILE = 'lane-report.json';
const WSB_FILE = 'mako-lane.wsb';
// The lane's steps, in the order lane-run.ps1 runs them. `expect` is the exit code that passes:
// the planted failure must fail its checks (S72's broken fixture app, run WITHOUT --expect-fail):
// exit 1, first-window-smoke's verdict code, with its own report saying not ok; a crash, a bad
// argument (exit 2), a missing node (9009) or a step that threw (-1) proves nothing and fails.
const STEPS = [
  { id: 'sandbox-user', expect: 'zero', what: 'the script runs as WDAGUtilityAccount, the sandbox\'s throwaway user' },
  { id: 'planted-failure', expect: 'planted', what: 'the first-window smoke on the never-boots fixture fails its checks (exit 1 and its own report says so), as planted' },
  { id: 'first-window-smoke', expect: 'zero', what: 'the first-window smoke on Mako passes' },
  { id: 'cut-checks', expect: 'zero', what: 'the cut-check scenarios (S74 (a)) pass' },
];

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function isWindowsAbsolute(p) {
  return typeof p === 'string' && /^[A-Za-z]:\\/.test(p) && !/[\r\n\0]/.test(p);
}

// Lower-cased, no trailing backslash, for "is one folder inside another" checks.
function norm(p) { return path.win32.normalize(p).replace(/[\\/]+$/, '').toLowerCase(); }
function inside(child, parent) {
  const c = norm(child); const p = norm(parent);
  return c === p || c.startsWith(p + '\\');
}

// The host folders the sandbox gets, checked before any file is written. Pure.
function checkHostPaths({ modulesDir, nodeDir, gitDir, laneDir }) {
  const problems = [];
  const named = { modules: modulesDir, node: nodeDir, git: gitDir, lane: laneDir };
  for (const [name, p] of Object.entries(named)) {
    if (!isWindowsAbsolute(p)) problems.push(`${name}: needs an absolute Windows path (C:\\...), got ${JSON.stringify(p)}`);
  }
  if (problems.length) return problems;
  // Only the lane's out folder is writable; it must not overlap anything mapped read-only, or
  // the sandbox could write into main's modules, Node or Git through it.
  for (const [name, p] of Object.entries({ modules: modulesDir, node: nodeDir, git: gitDir })) {
    if (inside(laneDir, p) || inside(p, laneDir)) problems.push(`lane: must not be inside, or contain, the ${name} folder (${p})`);
  }
  return problems;
}

// The sandbox's configuration. Pure; every value comes from checkHostPaths-checked paths.
function buildWsb({ modulesDir, nodeDir, gitDir, laneDir, memoryMb = 8192 }) {
  const problems = checkHostPaths({ modulesDir, nodeDir, gitDir, laneDir });
  if (problems.length) throw new Error(problems.join('; '));
  const map = (host, sandbox, readOnly) => [
    '    <MappedFolder>',
    `      <HostFolder>${xmlEscape(host)}</HostFolder>`,
    `      <SandboxFolder>${xmlEscape(sandbox)}</SandboxFolder>`,
    `      <ReadOnly>${readOnly ? 'true' : 'false'}</ReadOnly>`,
    '    </MappedFolder>',
  ].join('\n');
  const command = `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${SANDBOX.input}\\${RUN_SCRIPT}`;
  return [
    '<Configuration>',
    '  <Networking>Disable</Networking>',
    '  <vGPU>Disable</vGPU>',
    '  <AudioInput>Disable</AudioInput>',
    '  <VideoInput>Disable</VideoInput>',
    '  <ClipboardRedirection>Disable</ClipboardRedirection>',
    '  <PrinterRedirection>Disable</PrinterRedirection>',
    '  <ProtectedClient>Enable</ProtectedClient>',
    `  <MemoryInMB>${Number(memoryMb) | 0}</MemoryInMB>`,
    '  <MappedFolders>',
    map(modulesDir, SANDBOX.modules, true),
    map(nodeDir, SANDBOX.node, true),
    map(gitDir, SANDBOX.git, true),
    map(path.win32.join(laneDir, 'in'), SANDBOX.input, true),
    map(path.win32.join(laneDir, 'out'), SANDBOX.output, false),
    '  </MappedFolders>',
    '  <LogonCommand>',
    `    <Command>${xmlEscape(command)}</Command>`,
    '  </LogonCommand>',
    '</Configuration>',
    '',
  ].join('\n');
}

// Is origin's URL this repository? Accepts the https and ssh forms GitHub gives, with or without .git.
function isThisRepo(url) {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(String(url || '').trim());
  return !!m && m[1].toLowerCase() === REPO_SLUG.toLowerCase();
}

// One git call's failure, with git's own reason when it gave one.
function gitFailure(args, r) {
  const why = (r && r.error && r.error.message) || String((r && r.stderr) || '').split(/\r?\n/).find(Boolean) || '';
  return `git ${args.join(' ')} failed (exit ${r ? r.status : 'none'})${why ? `: ${why.slice(0, 200)}` : ''}`;
}

// Trust check on the commit to test, read from this main clone through an injected git runner (so
// the test needs no repository). ref is an origin branch name or a 40-character commit.
// git(args) returns { status, stdout, stderr, error }. Returns { ok, problems, head, branch, bundleRef }.
const DEP_FILES = ['app/package.json', 'app/package-lock.json'];
function checkCommit(git, ref) {
  const problems = [];
  const run = (args) => {
    const r = git(args) || {};
    if (r.status !== 0) { problems.push(gitFailure(args, r)); return null; }
    return String(r.stdout || '');
  };
  const result = (head = '', branch = '') => ({ ok: problems.length === 0, problems, head, branch, bundleRef: branch ? `refs/remotes/origin/${branch}` : '' });
  if (typeof ref !== 'string' || !(/^[0-9a-f]{40}$/.test(ref) || /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(ref)) || ref.includes('..') || ref.endsWith('/')) {
    problems.push(`ref: give an origin branch name or a 40-character commit, not ${JSON.stringify(ref)}`);
    return result();
  }
  const url = run(['remote', 'get-url', 'origin']);
  if (url !== null && !isThisRepo(url)) problems.push(`origin is not ${REPO_SLUG} (${url.trim()})`);
  // refs/remotes/origin/* must hold origin's branches only: a clone that also fetches PR heads
  // (+refs/pull/*/head:refs/remotes/origin/pr/*) would make a fork PR's head look like a branch.
  const fetch = run(['config', '--get-all', 'remote.origin.fetch']);
  if (fetch !== null) {
    const specs = fetch.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (specs.length !== 1 || specs[0] !== '+refs/heads/*:refs/remotes/origin/*') {
      problems.push(`origin's fetch setting must be +refs/heads/*:refs/remotes/origin/* alone, not ${JSON.stringify(specs)}`);
    }
  }
  const target = /^[0-9a-f]{40}$/.test(ref) ? ref : `refs/remotes/origin/${ref}`;
  const headOut = run(['rev-parse', '--verify', '--end-of-options', `${target}^{commit}`]);
  const head = headOut === null ? '' : headOut.trim();
  if (headOut !== null && !/^[0-9a-f]{40}$/.test(head)) problems.push(`${ref} is not a commit (${head})`);
  if (!head || problems.length) return result(head);
  const branches = run(['branch', '-r', '--contains', head, '--format=%(refname)']);
  let branch = '';
  if (branches !== null) {
    const own = branches.split(/\r?\n/).map((x) => x.trim())
      .filter((x) => x.startsWith('refs/remotes/origin/') && x !== 'refs/remotes/origin/HEAD');
    if (!own.length) problems.push(`${head} is on none of origin's branches (a fork PR's head is never run)`);
    else {
      const named = target.startsWith('refs/remotes/origin/') && own.includes(target) ? target : null;
      branch = (named || own.find((x) => x === 'refs/remotes/origin/main') || own[0]).replace('refs/remotes/origin/', '');
    }
  }
  // The sandbox runs the commit with main's installed node_modules, so its dependencies must be main's.
  const deps = git(['diff', '--quiet', 'origin/main', head, '--', ...DEP_FILES]) || {};
  if (deps.status === 1) problems.push(`${DEP_FILES.join(' or ')} differs from origin/main, so main's installed modules can't test it`);
  else if (deps.status !== 0) problems.push(gitFailure(['diff', '--quiet', 'origin/main', head, '--', ...DEP_FILES], deps));
  return result(head, branch);
}

// The copy of this file that runs must be a clean checkout of origin/main: it chooses the trust
// check, the .wsb and the logon script, so the branch under test never does.
function checkRunner(git) {
  const problems = [];
  const one = (args) => {
    const r = git(args) || {};
    if (r.status !== 0) { problems.push(`runner: ${gitFailure(args, r)}`); return null; }
    return String(r.stdout || '').trim();
  };
  const head = one(['rev-parse', 'HEAD']);
  const main = one(['rev-parse', 'origin/main']);
  if (head !== null && main !== null && head !== main) problems.push(`runner: this copy of sandbox-lane.js is at ${head}, not origin/main (${main}); run it from main's checkout`);
  const dirty = one(['status', '--porcelain', '--untracked-files=normal']);
  if (dirty) problems.push('runner: this copy of sandbox-lane.js has uncommitted changes');
  return problems;
}

// Shown in a comment the agent account posts, so only plain, short text from the sandbox gets in:
// no Markdown that breaks out of the line, no @-mention, no handle.
function plain(v, max = 200) {
  // A bare link (`://`) is broken too, so GitHub doesn't turn sandbox text into one.
  return String(v == null ? '' : v).replace(/[`@<>\[\]\r\n]/g, ' ').replace(/:\/\//g, ': //').replace(/\s+/g, ' ').trim().slice(0, max);
}
const isSha = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);

// The lane's verdict from what the sandbox wrote. Pure.
// laneReport: { head, headError, steps: [{ id, exit }] } (lane-report.json); cutReport:
// cut-checks-report.json; plantedReport: the planted run's smoke-report.json; errors: read errors.
function laneVerdict({ input, laneReport, cutReport, plantedReport, errors = {} }) {
  const failures = [];
  if (!input || !isSha(input.head)) failures.push(`${INPUT_FILE}: ${errors.input || 'has no commit'}`);
  if (!laneReport || !Array.isArray(laneReport.steps)) {
    failures.push(`${REPORT_FILE}: ${errors.laneReport || 'has no steps'}; the sandbox didn't finish`);
    return { ok: false, failures };
  }
  if (!isSha(laneReport.head)) {
    failures.push(`the sandbox could not read its commit${laneReport.headError ? ` (${plain(laneReport.headError)})` : ''}`);
  } else if (input && isSha(input.head) && laneReport.head !== input.head) {
    failures.push(`the sandbox ran ${laneReport.head}, not the asked-for ${input.head}`);
  }
  for (const step of STEPS) {
    const got = laneReport.steps.find((s) => s && s.id === step.id);
    if (!got || !Number.isInteger(got.exit)) { failures.push(`${step.id}: did not run`); continue; }
    if (step.expect === 'zero') { if (got.exit !== 0) failures.push(`${step.id}: exit ${got.exit}, but ${step.what}`); continue; }
    // The planted failure: exit 1, the smoke's verdict code, and its own report on the fixture saying not ok.
    if (got.exit !== 1) failures.push(`${step.id}: exit ${got.exit}, not 1, so it failed for some other reason than its checks; ${step.what}`);
    else if (!plantedReport || plantedReport.ok !== false || !/never-boots$/.test(String(plantedReport.app || '').replace(/[\\/]+$/, ''))) {
      failures.push(`${step.id}: exit 1, but its smoke-report.json ${errors.plantedReport || 'does not show the never-boots fixture failing'}`);
    }
  }
  const unknown = laneReport.steps.filter((s) => !s || !STEPS.some((x) => x.id === s.id));
  if (unknown.length) failures.push(`unknown step(s) in the report: ${unknown.map((s) => plain(s && s.id, 60)).join(', ')}`);
  // On a PC cut-checks.js lets a scenario skip; in the lane, as on CI, a skip is a failure.
  if (!cutReport || !Array.isArray(cutReport.results)) failures.push(`cut-checks-report.json: ${errors.cutReport || 'has no results'}`);
  else {
    if (cutReport.results.length === 0) failures.push('cut-checks ran no scenario');
    for (const r of cutReport.results) if (r && r.skipped) failures.push(`cut-checks: ${plain(r.id, 60)} was skipped (${plain(r.skipped)})`);
  }
  return { ok: failures.length === 0, failures };
}

// The PR comment the agent account posts. Pure; it repeats only the lane's own outputs, cleaned.
function formatReport({ input, laneReport, cutReport }, v) {
  const lines = [];
  lines.push(`## Sandboxed test lane (S74 (b)): ${v.ok ? 'PASS' : 'FAIL'}`);
  lines.push('');
  const head = input && isSha(input.head) ? input.head : 'unknown';
  lines.push(`- Commit: \`${head}\` on \`${plain(input && input.branch, 100) || 'unknown'}\`, prepared ${plain(input && input.preparedAt, 40) || 'unknown'}.`);
  const userOk = laneReport && Array.isArray(laneReport.steps) && laneReport.steps.some((st) => st && st.id === 'sandbox-user' && st.exit === 0);
  lines.push(userOk
    ? '- Where: Windows Sandbox, as `WDAGUtilityAccount`, no network, the commit fetched from a git bundle; discarded when it closed.'
    : '- Where: not confirmed: the script did not pass its sandbox-user check.');
  if (laneReport && Array.isArray(laneReport.steps)) {
    for (const step of STEPS) {
      const got = laneReport.steps.find((s) => s && s.id === step.id);
      lines.push(`- \`${step.id}\`: ${got && Number.isInteger(got.exit) ? `exit ${got.exit}` : 'did not run'} (${step.what}).`);
    }
  }
  if (cutReport && Array.isArray(cutReport.results)) {
    const n = cutReport.results.length;
    const failed = cutReport.results.filter((r) => r && (r.error || (r.checks || []).some((c) => !c.ok))).length;
    const secs = Number.isFinite(cutReport.seconds) ? `${cutReport.seconds} s` : 'an unknown time';
    lines.push(`- Cut-check scenarios: ${n} ran, ${failed} failed, in ${secs}.`);
  }
  if (!v.ok) {
    lines.push('');
    lines.push('Failures:');
    for (const f of v.failures) lines.push(`- ${plain(f, 400)}`);
  }
  return lines.join('\n') + '\n';
}

// { value, error }: a missing file and a broken one are told apart, never both read as "no report".
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    // The error code only: the message names host paths, and this text reaches the PR comment.
    return { value: null, error: e && e.code === 'ENOENT' ? 'is missing' : `is unreadable (${(e && /^[A-Z]+$/.test(e.code) && e.code) || 'unknown error'})` };
  }
  // Never the parser's text: it quotes the file, which the sandbox wrote.
  try { return { value: JSON.parse(text.replace(/^\uFEFF/, '')), error: null }; } catch {
    return { value: null, error: 'is not valid JSON' };
  }
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (cmd !== 'prepare' && cmd !== 'report') throw new Error('first argument must be prepare or report');
  const out = { cmd, lane: null, ref: null, node: null, git: null };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const v = rest[i + 1];
    if (a === '--lane' || a === '--ref' || a === '--node' || a === '--git') {
      if (typeof v !== 'string' || !v || v.startsWith('--')) throw new Error(`${a} needs a value`);
      out[a.slice(2)] = v; i++;
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!out.lane) throw new Error('--lane is required');
  if (cmd === 'prepare' && !out.ref) throw new Error('prepare needs --ref <the origin branch or commit to test>');
  if (cmd === 'report' && (out.node || out.git || out.ref)) throw new Error('report takes only --lane');
  return out;
}

// Everything prepare checks before it writes a file. Pure apart from what it is given:
// git(args) runs git in this main clone; exists(p) and isEmptyOrMissing(p) read the disk.
function planPrepare({ runnerRoot, ref, nodeDir, gitDir, laneDir, git, exists, isEmptyOrMissing }) {
  const modulesDir = isWindowsAbsolute(runnerRoot) ? path.win32.join(runnerRoot, 'app', 'node_modules') : runnerRoot;
  const problems = checkHostPaths({ modulesDir, nodeDir, gitDir, laneDir });
  if (problems.length) return { problems, modulesDir };
  if (!exists(path.win32.join(nodeDir, 'node.exe'))) problems.push(`node: no node.exe in ${nodeDir}`);
  if (!exists(path.win32.join(gitDir, 'cmd', 'git.exe'))) problems.push(`git: no cmd\\git.exe in ${gitDir}`);
  if (!exists(path.win32.join(modulesDir, 'electron'))) problems.push('modules: this main clone has no app\\node_modules (run npm ci in its app folder first; the sandbox has no network)');
  if (!isEmptyOrMissing(laneDir)) problems.push(`lane: ${laneDir} is not empty (use a new folder per run)`);
  problems.push(...checkRunner(git));
  const trust = checkCommit(git, ref);
  problems.push(...trust.problems);
  return { problems, trust, modulesDir };
}

function prepare(opts, { runnerRoot }) {
  if (process.platform !== 'win32') throw new Error('prepare runs on Windows only (the lane is Windows Sandbox)');
  const nodeDir = path.resolve(opts.node || path.dirname(process.execPath));
  let gitDir = opts.git && path.resolve(opts.git);
  if (!gitDir) {
    const found = helpers.resolve('git');
    if (!found.ok) throw new Error(`Git for Windows was not found (${found.reason}); pass --git <its folder>`);
    gitDir = path.resolve(path.dirname(found.exe), '..');
  }
  const laneDir = path.resolve(opts.lane);
  const git = (args) => helpers.spawnSync(path.join(gitDir, 'cmd', 'git.exe'), ['-C', runnerRoot, ...args], { encoding: 'utf8', windowsHide: true });
  const isEmptyOrMissing = (p) => !fs.existsSync(p) || fs.readdirSync(p).length === 0;
  const { problems, trust, modulesDir } = planPrepare({ runnerRoot, ref: opts.ref, nodeDir, gitDir, laneDir, git, exists: fs.existsSync, isEmptyOrMissing });
  if (problems.length) throw new Error(problems.join('\n  '));

  fs.mkdirSync(path.join(laneDir, 'in'), { recursive: true });
  fs.mkdirSync(path.join(laneDir, 'out'), { recursive: true });
  // The commit reaches the sandbox only as git objects: `git bundle` runs none of its code.
  const bundle = path.join(laneDir, 'in', BUNDLE_FILE);
  const made = git(['bundle', 'create', bundle, trust.bundleRef]);
  if (!made || made.status !== 0) throw new Error(gitFailure(['bundle', 'create', BUNDLE_FILE, trust.bundleRef], made));
  // The logon script is this main clone's, never the tested commit's.
  fs.copyFileSync(path.join(__dirname, 'sandbox-lane-run.ps1'), path.join(laneDir, 'in', RUN_SCRIPT));
  const input = { head: trust.head, branch: trust.branch, bundleRef: trust.bundleRef, preparedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(laneDir, 'in', INPUT_FILE), JSON.stringify(input, null, 2) + '\n');
  const wsb = path.join(laneDir, WSB_FILE);
  fs.writeFileSync(wsb, buildWsb({ modulesDir, nodeDir, gitDir, laneDir }));
  return { wsb, input };
}

// The sandbox may write anything in out, links and junctions included, so a report is read only when
// no part of its path from its folder (in or out) down is a link, and its real path stays inside
// that folder; otherwise the host would read (and echo) a file the sandbox pointed it at.
const LINKED = 'is behind a link, so it was not read';
function linkFree(base, file) {
  const rel = path.relative(base, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return LINKED;
  let at = base;
  for (const part of rel.split(path.sep)) {
    at = path.join(at, part);
    let st;
    try { st = fs.lstatSync(at); } catch (e) { return e && e.code === 'ENOENT' ? null : `is unreadable (${(e && e.code) || 'unknown error'})`; }
    if (st.isSymbolicLink()) return LINKED;
  }
  try {
    const realBase = fs.realpathSync(base);
    const real = path.relative(realBase, fs.realpathSync(file));
    if (!real || real.startsWith('..') || path.isAbsolute(real)) return LINKED;
  } catch (e) { return `is unreadable (${(e && e.code) || 'unknown error'})`; }
  return null;
}

function readLane(laneDir) {
  const files = {
    input: path.join(laneDir, 'in', INPUT_FILE),
    laneReport: path.join(laneDir, 'out', REPORT_FILE),
    cutReport: path.join(laneDir, 'out', 'cut-checks-report.json'),
    plantedReport: path.join(laneDir, 'out', 'planted', 'smoke-report.json'),
  };
  const parts = { errors: {} };
  for (const [k, f] of Object.entries(files)) {
    const base = path.join(laneDir, path.relative(laneDir, f).split(path.sep)[0]);
    const refused = linkFree(base, f);
    if (refused) { parts[k] = null; parts.errors[k] = refused; continue; }
    const r = readJson(f);
    parts[k] = r.value;
    if (r.error) parts.errors[k] = r.error;
  }
  return parts;
}

function report(opts) {
  const parts = readLane(path.resolve(opts.lane));
  const v = laneVerdict(parts);
  return { v, text: formatReport(parts, v) };
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (e) { process.stderr.write(`sandbox-lane: ${e.message}\n`); return 2; }
  try {
    if (opts.cmd === 'prepare') {
      const { wsb, input } = prepare(opts, { runnerRoot: path.resolve(__dirname, '..', '..') });
      process.stdout.write(`sandbox-lane: prepared ${input.head} (${input.branch}).\n`);
      process.stdout.write(`Start it with: WindowsSandbox.exe "${wsb}"\n`);
      process.stdout.write(`When the sandbox has closed: node app/e2e/sandbox-lane.js report --lane "${path.dirname(wsb)}"\n`);
      return 0;
    }
    const { v, text } = report(opts);
    process.stdout.write(text);
    return v.ok ? 0 : 1;
  } catch (e) {
    process.stderr.write(`sandbox-lane: refused:\n  ${e.message}\n`);
    return 1;
  }
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = {
  SANDBOX, STEPS, REPORT_FILE, INPUT_FILE, RUN_SCRIPT,
  xmlEscape, isWindowsAbsolute, checkHostPaths, buildWsb, isThisRepo, checkCommit, checkRunner, BUNDLE_FILE,
  planPrepare, plain, laneVerdict, formatReport, readJson, readLane, parseArgs, main,
};
