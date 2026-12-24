'use strict';
// Run (on the host, H1, never inside the sandbox):
//   node app/e2e/sandbox-lane.js prepare --lane <empty dir> [--node <dir>] [--git <dir>]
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
//   mako-lane.wsb    the sandbox's configuration (buildWsb below): the checkout, Node and Git are
//                    mapped READ-ONLY; only the lane's `out` folder is writable; networking, the
//                    microphone, the camera, the clipboard and printers are off; the logon command
//                    runs lane-run.ps1 and nothing else.
//   in\lane-run.ps1  the script the sandbox runs at logon (copied from sandbox-lane-run.ps1 here).
//                    It refuses unless it runs as WDAGUtilityAccount, so it never runs on Blue's own
//                    Windows account or any other real one.
//   in\lane-input.json  what was asked: the commit, the branch it is on, and when.
//   out\             empty; the sandbox writes lane-report.json and the E2E reports here.
// It refuses code it can't trust: the checkout's `origin` must be this repository, the working tree
// must be clean, and HEAD must be on one of origin's own branches (so a fork PR's head, which reaches
// a clone only as refs/pull/N/head, is never run).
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
const { spawnSync } = require('child_process');

const REPO_SLUG = 'ABlueAI/AgentCommandCenter';
// Paths inside the sandbox. Windows Sandbox maps each host folder to the SandboxFolder given.
const SANDBOX = {
  repo: 'C:\\lane\\repo',
  node: 'C:\\lane\\node',
  git: 'C:\\lane\\git',
  input: 'C:\\lane\\in',
  output: 'C:\\lane\\out',
};
const RUN_SCRIPT = 'lane-run.ps1';
const INPUT_FILE = 'lane-input.json';
const REPORT_FILE = 'lane-report.json';
const WSB_FILE = 'mako-lane.wsb';
// The lane's steps, in the order lane-run.ps1 runs them. `expect` is the exit code that passes:
// the planted failure must fail (it is S72's broken fixture app, run WITHOUT --expect-fail).
const STEPS = [
  { id: 'sandbox-user', expect: 'zero', what: 'the script runs as WDAGUtilityAccount, the sandbox\'s throwaway user' },
  { id: 'planted-failure', expect: 'nonzero', what: 'the first-window smoke on the never-boots fixture fails, as planted' },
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
function norm(p) { return p.replace(/[\\/]+$/, '').toLowerCase(); }
function inside(child, parent) {
  const c = norm(child); const p = norm(parent);
  return c === p || c.startsWith(p + '\\');
}

// The host folders the sandbox gets, checked before any file is written. Pure.
function checkHostPaths({ checkout, nodeDir, gitDir, laneDir }) {
  const problems = [];
  const named = { checkout, node: nodeDir, git: gitDir, lane: laneDir };
  for (const [name, p] of Object.entries(named)) {
    if (!isWindowsAbsolute(p)) problems.push(`${name}: needs an absolute Windows path (C:\\...), got ${JSON.stringify(p)}`);
  }
  if (problems.length) return problems;
  // Only the lane's out folder is writable; it must not overlap anything mapped read-only, or
  // the sandbox could write into the checkout, Node or Git through it.
  for (const [name, p] of Object.entries({ checkout, node: nodeDir, git: gitDir })) {
    if (inside(laneDir, p) || inside(p, laneDir)) problems.push(`lane: must not be inside, or contain, the ${name} folder (${p})`);
  }
  return problems;
}

// The sandbox's configuration. Pure; every value comes from checkHostPaths-checked paths.
function buildWsb({ checkout, nodeDir, gitDir, laneDir, memoryMb = 8192 }) {
  const problems = checkHostPaths({ checkout, nodeDir, gitDir, laneDir });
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
    map(checkout, SANDBOX.repo, true),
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

// Trust check on the checkout, through an injected git runner so the test needs no repository.
// git(args) returns { status, stdout }. Returns { ok, problems, head, branch }.
function checkTrusted(git) {
  const problems = [];
  const run = (args) => {
    const r = git(args) || {};
    if (r.status !== 0) { problems.push(`git ${args.join(' ')} failed (exit ${r.status})`); return null; }
    return String(r.stdout || '');
  };
  const url = run(['remote', 'get-url', 'origin']);
  if (url !== null && !isThisRepo(url)) problems.push(`origin is not ${REPO_SLUG} (${url.trim()})`);
  const dirty = run(['status', '--porcelain', '--untracked-files=normal']);
  if (dirty !== null && dirty.trim()) problems.push('the working tree has changes; the lane runs only committed code');
  const headOut = run(['rev-parse', 'HEAD']);
  const head = headOut === null ? '' : headOut.trim();
  if (headOut !== null && !/^[0-9a-f]{40}$/.test(head)) problems.push(`HEAD is not a commit (${head})`);
  const branches = run(['branch', '-r', '--contains', 'HEAD', '--format=%(refname)']);
  let branch = '';
  if (branches !== null) {
    const own = branches.split(/\r?\n/).map((s) => s.trim())
      .filter((s) => s.startsWith('refs/remotes/origin/') && s !== 'refs/remotes/origin/HEAD');
    if (!own.length) problems.push('HEAD is on none of origin\'s branches (a fork PR\'s head is never run)');
    else branch = (own.find((s) => s === 'refs/remotes/origin/main') || own[0]).replace('refs/remotes/origin/', '');
  }
  return { ok: problems.length === 0, problems, head, branch };
}

// The lane's verdict from what the sandbox wrote. Pure.
// laneReport: { head, steps: [{ id, exit }] } (lane-report.json); cutReport: cut-checks-report.json.
function laneVerdict({ input, laneReport, cutReport }) {
  const failures = [];
  if (!input || !input.head) failures.push(`${INPUT_FILE} is missing or has no commit`);
  if (!laneReport || !Array.isArray(laneReport.steps)) {
    failures.push(`${REPORT_FILE} is missing or unreadable: the sandbox didn't finish`);
    return { ok: false, failures };
  }
  if (input && input.head && laneReport.head !== input.head) {
    failures.push(`the sandbox ran ${laneReport.head || 'no commit'}, not the asked-for ${input.head}`);
  }
  for (const step of STEPS) {
    const got = laneReport.steps.find((s) => s && s.id === step.id);
    if (!got || !Number.isInteger(got.exit)) { failures.push(`${step.id}: did not run`); continue; }
    const pass = step.expect === 'zero' ? got.exit === 0 : got.exit !== 0;
    if (!pass) failures.push(`${step.id}: exit ${got.exit}, but ${step.what}`);
  }
  const unknown = laneReport.steps.filter((s) => !s || !STEPS.some((x) => x.id === s.id));
  if (unknown.length) failures.push(`unknown step(s) in the report: ${unknown.map((s) => JSON.stringify(s && s.id)).join(', ')}`);
  // On a PC cut-checks.js lets a scenario skip; in the lane, as on CI, a skip is a failure.
  if (!cutReport || !Array.isArray(cutReport.results)) failures.push('cut-checks-report.json is missing or unreadable');
  else {
    if (cutReport.results.length === 0) failures.push('cut-checks ran no scenario');
    for (const r of cutReport.results) if (r && r.skipped) failures.push(`cut-checks: ${r.id} was skipped (${r.skipped})`);
  }
  return { ok: failures.length === 0, failures };
}

// The PR comment the agent account posts. Pure; it repeats only the lane's own outputs.
function formatReport({ input, laneReport, cutReport }, v) {
  const lines = [];
  lines.push(`## Sandboxed test lane (S74 (b)): ${v.ok ? 'PASS' : 'FAIL'}`);
  lines.push('');
  lines.push(`- Commit: \`${(input && input.head) || 'unknown'}\` on \`${(input && input.branch) || 'unknown'}\`, prepared ${(input && input.preparedAt) || 'unknown'}.`);
  lines.push('- Where: Windows Sandbox, as `WDAGUtilityAccount`, no network, checkout read-only; discarded when it closed.');
  if (laneReport && Array.isArray(laneReport.steps)) {
    for (const step of STEPS) {
      const got = laneReport.steps.find((s) => s && s.id === step.id);
      lines.push(`- \`${step.id}\`: ${got && Number.isInteger(got.exit) ? `exit ${got.exit}` : 'did not run'} (${step.what}).`);
    }
  }
  if (cutReport && Array.isArray(cutReport.results)) {
    const n = cutReport.results.length;
    const failed = cutReport.results.filter((r) => r && (r.error || (r.checks || []).some((c) => !c.ok))).length;
    lines.push(`- Cut-check scenarios: ${n} ran, ${failed} failed, in ${cutReport.seconds} s.`);
  }
  if (!v.ok) {
    lines.push('');
    lines.push('Failures:');
    for (const f of v.failures) lines.push(`- ${f}`);
  }
  return lines.join('\n') + '\n';
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (cmd !== 'prepare' && cmd !== 'report') throw new Error('first argument must be prepare or report');
  const out = { cmd, lane: null, node: null, git: null };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const v = rest[i + 1];
    if (a === '--lane' || a === '--node' || a === '--git') {
      if (typeof v !== 'string' || !v || v.startsWith('--')) throw new Error(`${a} needs a value`);
      out[a.slice(2)] = v; i++;
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!out.lane) throw new Error('--lane is required');
  if (cmd === 'report' && (out.node || out.git)) throw new Error('report takes only --lane');
  return out;
}

// The folder holding a program found on PATH (node.exe's folder; Git's install root, above cmd\).
function whereIs(exe) {
  const r = spawnSync('where.exe', [exe], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 || !r.stdout) return null;
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || null;
}

function prepare(opts, { repoRoot }) {
  if (process.platform !== 'win32') throw new Error('prepare runs on Windows only (the lane is Windows Sandbox)');
  const nodeDir = opts.node || path.dirname(process.execPath);
  let gitDir = opts.git;
  if (!gitDir) {
    const gitExe = whereIs('git.exe');
    if (!gitExe) throw new Error('git.exe is not on PATH; pass --git <Git for Windows folder>');
    gitDir = path.resolve(path.dirname(gitExe), '..');
  }
  const laneDir = path.resolve(opts.lane);
  const problems = checkHostPaths({ checkout: repoRoot, nodeDir, gitDir, laneDir });
  if (!fs.existsSync(path.join(nodeDir, 'node.exe'))) problems.push(`node: no node.exe in ${nodeDir}`);
  if (!fs.existsSync(path.join(gitDir, 'cmd', 'git.exe'))) problems.push(`git: no cmd\\git.exe in ${gitDir}`);
  if (!fs.existsSync(path.join(repoRoot, 'app', 'node_modules', 'electron'))) problems.push('the checkout has no app\\node_modules (run npm ci in app first; the sandbox has no network)');
  if (fs.existsSync(laneDir) && fs.readdirSync(laneDir).length) problems.push(`lane: ${laneDir} is not empty (use a new folder per run)`);
  const git = (args) => spawnSync(path.join(gitDir, 'cmd', 'git.exe'), ['-C', repoRoot, ...args], { encoding: 'utf8', windowsHide: true });
  const trust = checkTrusted(git);
  problems.push(...trust.problems);
  if (problems.length) throw new Error(problems.join('\n  '));

  fs.mkdirSync(path.join(laneDir, 'in'), { recursive: true });
  fs.mkdirSync(path.join(laneDir, 'out'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'sandbox-lane-run.ps1'), path.join(laneDir, 'in', RUN_SCRIPT));
  const input = { head: trust.head, branch: trust.branch, preparedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(laneDir, 'in', INPUT_FILE), JSON.stringify(input, null, 2) + '\n');
  const wsb = path.join(laneDir, WSB_FILE);
  fs.writeFileSync(wsb, buildWsb({ checkout: repoRoot, nodeDir, gitDir, laneDir }));
  return { wsb, input };
}

function report(opts) {
  const laneDir = path.resolve(opts.lane);
  const parts = {
    input: readJson(path.join(laneDir, 'in', INPUT_FILE)),
    laneReport: readJson(path.join(laneDir, 'out', REPORT_FILE)),
    cutReport: readJson(path.join(laneDir, 'out', 'cut-checks-report.json')),
  };
  const v = laneVerdict(parts);
  return { v, text: formatReport(parts, v) };
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (e) { process.stderr.write(`sandbox-lane: ${e.message}\n`); return 2; }
  try {
    if (opts.cmd === 'prepare') {
      const { wsb, input } = prepare(opts, { repoRoot: path.resolve(__dirname, '..', '..') });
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
  xmlEscape, isWindowsAbsolute, checkHostPaths, buildWsb, isThisRepo, checkTrusted,
  laneVerdict, formatReport, parseArgs, main,
};
