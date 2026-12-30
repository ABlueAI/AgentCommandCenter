'use strict';
// Run: node app/composer/codex-review-start.test.js
//
// S80, for S83's Codex review lane (codex-review-start.js): the review reads the one worker's own
// worktree, and its pane runs only the line Mako builds. The first part runs the whole chain on the
// real dispatch core, both adapters, the real review files, real git and claim-check.js's own folder
// read; on Windows the line runs in powershell.exe with a stand-in codex, elsewhere the stand-in gets
// the same arguments directly. The rest is one refusal per check.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const cr = require('./codex-review');
const { createCodexReviewStart } = require('./codex-review-start');
const { readWorktreeState } = require('./claim-check');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter, createCodexAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore } = require('./dispatch-server');

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-review-start-')));
const REPO = 'AgentCommandCenter';
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@invalid', ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
const run = async (cmd, args, opts) => execFileSync(cmd, args, { env: opts.env, windowsHide: true, stdio: 'pipe' }).toString();
const readState = (dir) => readWorktreeState({ run, dir, env: process.env });

// The shared checkout, and two workers' worktrees of it.
const shared = path.join(tmp, 'shared');
fs.mkdirSync(path.join(shared, 'app'), { recursive: true });
git(shared, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(shared, 'app', 'a.js'), 'one\n');
git(shared, 'add', '.');
git(shared, 'commit', '-q', '-m', 'first');
const treeA = path.join(tmp, 'lane-a');
const treeB = path.join(tmp, 'lane-b');
const treeC = path.join(tmp, 'lane-c');
const treeD = path.join(tmp, 'lane-d');
const treeSettings = path.join(tmp, 'lane-settings');
for (const [dir, b] of [[treeA, 'a'], [treeB, 'b'], [treeC, 'c'], [treeD, 'd'], [treeSettings, 's']]) git(shared, 'worktree', 'add', '-q', '-b', b, dir);

fs.mkdirSync(path.join(treeSettings, '.codex'));
// Shaped like a submodule: a .git file, but not a linked worktree's.
const sub = path.join(tmp, 'sub');
fs.mkdirSync(sub);
fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../shared/.git/modules/sub\n');

const LANE = (o) => ({ lane_id: 'a', does: 'Change a', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: ['app/a.js'], check: 'its test', tier: 1, context: 'none', ...o });
const REVIEW = (o) => LANE({ lane_id: 'review', does: 'Second review of a', provider: 'codex', model: 'gpt-5.5', files: [], check: 'findings', after: ['a'], ...o });

// A stand-in codex: writes down where it ran and what it was given, then a clean review.
const stub = path.join(tmp, 'stub');
fs.mkdirSync(stub);
fs.writeFileSync(path.join(stub, 'stub.js'), `const fs = require('fs'); const path = require('path');
const args = process.argv.slice(2);
fs.writeFileSync(path.join(__dirname, 'seen.json'), JSON.stringify({ cwd: fs.realpathSync.native(process.cwd()), args }));
const receipt = { v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [] };
if (process.env.STUB_WRITES) fs.writeFileSync('planted.txt', 'x');
fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], '- [LOW] app/a.js:1 - a stale word\\n\\n\`\`\`mako-receipt\\n' + JSON.stringify(receipt) + '\\n\`\`\`\\n');
`);
fs.writeFileSync(path.join(stub, 'codex.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0stub.js" %*\r\nexit /b %ERRORLEVEL%\r\n`);
const seen = () => JSON.parse(fs.readFileSync(path.join(stub, 'seen.json'), 'utf8'));

function runLine(cwd, command, req, writes) {
  const env = { ...process.env, ...(writes ? { STUB_WRITES: '1' } : {}) };
  if (process.platform === 'win32') {
    const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    delete env.Path;
    env.PATH = `${stub};${sys32}`;
    const r = spawnSync(path.join(sys32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], { cwd, env, encoding: 'utf8', timeout: 60000 });
    if (r.error) throw r.error;
    return;
  }
  const r = req.codex_review;
  const { argv } = cr.reviewCommand({ model: req.model, effort: req.effort, briefFile: r.brief_file, outputFile: r.output_file, exitFile: r.exit_file });
  const res = spawnSync(process.execPath, [path.join(stub, 'stub.js'), ...argv], { cwd, env, encoding: 'utf8', timeout: 60000 });
  fs.writeFileSync(r.exit_file, String(res.status));
}

let count = 0;
function chain(o) {
  const opts = o || {};
  const dir = path.join(tmp, `case-${++count}`);
  const root = path.join(dir, 'review');
  const log = createEventLog({ dir: path.join(dir, 'log') });
  log.readBack();
  const live = new Map();
  const opened = [];
  const events = [];
  const plans = [];
  const folders = [opts.tree || treeA];
  let lastReq = null;
  let clock = Date.parse('2026-12-30T08:00:00Z');
  const start = createCodexReviewStart({
    root, readState,
    planOf: (task, lane) => (task === 'task-a' && lane === 'review' ? plans[plans.length - 1] || null : null),
    foldersOf: (task, lane) => (task === 'task-a' && lane === 'a' ? folders : []),
    open: async (x) => {
      opened.push(x);
      live.set('pane-review', {});
      runLine(x.cwd, x.command, lastReq, opts.writes);
      return { ok: true, pane_id: 'pane-review', command: x.command, cwd: x.cwd };
    },
  });
  const status = (id) => (live.has(id) ? live.get(id) : null);
  const deps = { log, records: [], fencedRoles: new Set(), isPaused: () => false, status, write: () => ({ ok: true }) };
  const claude = createClaudeAdapter({ ...deps, mintSessionId: () => '00000000-0000-4000-8000-000000000001', lastMessage: () => undefined,
    launch: async () => { live.set('pane-a', { pane_id: 'pane-a', state: 'turn_ended', since: '2026-12-30T08:00:00Z', model: 'opus-5.5', effort: 'high', tier: 1 }); return { ok: true, pane_id: 'pane-a' }; } });
  const codex = createCodexAdapter({ ...deps, review: cr.createReviewFiles({ root }), codexVersion: () => cr.CODEX_PIN, worktreeState: start.worktreeState,
    launch: (req) => { lastReq = req; return start.launch(req); } });
  let core;
  const sendPath = createSendPath({ write: deps.write, sleep: async () => {}, log, onNotDelivered: () => {}, isPaused: () => core.isPaused() });
  core = createDispatchCore({ unguardedAdaptersForTests: true, log, adapters: { claude, codex }, repos: () => [REPO], sendPath, sleep: async (ms) => { clock += ms; },
    now: () => new Date(clock), randomId: () => `id${plans.length}`, onEvent: (e) => events.push(e),
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date(clock)) });
  return { core, events, opened, plans, folders, tick: () => core.tickWatch() };
}

async function throughTheCore() {
  process.stdout.write('A plan with one worker and its review, on the real core, adapters and git\n');
  const NEW_PLAN = 'another plan and a second folder came while it ran';
  const GONE = 'the reviewed folder was removed while it ran';
  const EMPTIED = 'the reviewed worktree was removed but its empty folder stayed';
  for (const what of ['a clean review', 'a review that wrote a file', NEW_PLAN, GONE, EMPTIED]) {
    process.stdout.write(` ${what}\n`);
    const writes = what === 'a review that wrote a file';
    const tree = { [GONE]: treeC, [EMPTIED]: treeD }[what] || treeA;
    const c = chain({ writes, tree });
    const lanes = [LANE(), REVIEW()];
    const p = await c.core.handle('c1', 'propose_plan', { task_id: 'task-a', title: 'Change a', repo: REPO, lanes });
    assert(!!p.ok, `the plan is taken ${p.ok ? '' : JSON.stringify(p)}`);
    c.plans.push({ repo: REPO, lanes });
    const a = await c.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'a' });
    assert(!!a.ok, `the worker starts ${a.ok ? '' : JSON.stringify(a)}`);
    const r = await c.core.handle('c1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'review' });
    assert(!!r.ok && r.ok.pane_id === 'pane-review', `the review starts ${r.ok ? '' : JSON.stringify(r)}`);
    assert(c.opened.length === 1 && c.opened[0].cwd === tree && c.opened[0].title === cr.CARD_TITLE, 'one pane, in the worker\'s own worktree, named as the review');
    assert(seen().cwd === tree && seen().args.slice(0, 3).join(' ') === 'exec --sandbox read-only', 'codex ran there, read-only');
    if (what === NEW_PLAN) {
      c.plans.push({ repo: REPO, lanes: [LANE({ lane_id: 'b' }), REVIEW({ after: ['b'] })] });
      c.folders.push(treeB);
    }
    if (what === GONE || what === EMPTIED) git(shared, 'worktree', 'remove', '--force', tree);
    if (what === EMPTIED) fs.mkdirSync(tree);
    await c.tick();
    await c.tick();
    const card = c.events.filter((e) => e.type === 'codex_review').pop().card;
    if (what === GONE || what === EMPTIED) {
      assert(card.state === 'failed' && /could not be checked after the review: the reviewed folder is gone, or no longer a worktree/.test(card.reason) && card.findings.length === 1, `the card is red, names the reason and keeps the finding (got ${JSON.stringify(card)})`);
    } else if (!writes) {
      assert(card.state === 'passed' && card.findings.length === 1 && card.findings[0].severity === 'LOW', `the card shows its finding (got ${JSON.stringify(card)})`);
    } else {
      assert(card.state === 'failed' && /worktree changed during a read-only review: planted\.txt/.test(card.reason), `a review that wrote a file in that folder is red (got ${card.reason})`);
      fs.rmSync(path.join(treeA, 'planted.txt'));
    }
  }
}

// One review lane, called directly.
function direct(o) {
  const opts = { plan: { repo: REPO, lanes: [LANE(), REVIEW()] }, folders: { a: [treeA], b: [treeB] }, ...o };
  const root = path.join(tmp, `case-${++count}`, 'review');
  const opened = [];
  const read = [];
  const s = createCodexReviewStart({
    root,
    planOf: opts.planOf || ((task, lane) => (task === 'task-a' && lane === 'review' ? opts.plan : null)),
    foldersOf: opts.foldersOf || ((task, lane) => (task === 'task-a' ? opts.folders[lane] : [])),
    readState: async (dir) => { read.push(dir); return opts.state || { state: 'ok' }; },
    open: async (x) => { opened.push(x); return opts.answer ? opts.answer(x) : { ok: true, pane_id: 'pane-1', command: x.command, cwd: x.cwd }; },
    ...(opts.platform ? { platform: opts.platform } : {}),
  });
  const files = cr.createReviewFiles({ root }).prepare({ task_id: 'task-a', lane_id: 'review', brief: 'Review it.' });
  const { command } = cr.reviewCommand({ model: 'gpt-5.5', effort: 'high', briefFile: files.brief_file, outputFile: files.output_file, exitFile: files.exit_file });
  const req = { provider: 'codex', repo: REPO, model: 'gpt-5.5', effort: 'high', tier: 1, role: null, task_id: 'task-a', lane_id: 'review', session_id: null, resume: false, codex_review: { command, ...files } };
  const before = () => s.worktreeState({ repo: REPO, task_id: 'task-a', lane_id: 'review' });
  return { s, opts, opened, read, req, files, before };
}

async function folders() {
  process.stdout.write('\nWhich folder a review reads\n');
  const plan = (...lanes) => ({ plan: { repo: REPO, lanes } });
  const cases = [
    ['a review that names no worker', plan(LANE(), REVIEW({ after: undefined })), /names no worker to review/],
    ['a review of two workers', plan(LANE(), LANE({ lane_id: 'b' }), REVIEW({ after: ['a', 'b'] })), /one worker's branch; propose one review lane for each worker/],
    ['a review of another review', plan(LANE(), REVIEW({ lane_id: 'r1' }), REVIEW({ after: ['r1'] })), /lane r1, which it waits for, is not a worker/],
    ['a lane that is no review', plan(LANE({ lane_id: 'review' })), /not a Codex review lane/],
    ['a lane in no plan', plan(LANE()), /no plan of this task has lane review/],
    ['a plan for another repository', { plan: { repo: 'other', lanes: [LANE(), REVIEW()] } }, /another repository/],
    ['a task with no plan', { plan: null }, /no plan of this task has lane review/],
    ['a worker with no folder', { folders: { a: [] } }, /worker a has no folder on record/],
    ['a worker with two folders', { folders: { a: [treeA, treeB] } }, /worker a has 2 folders/],
    ['folders that can\'t be read', { folders: {} }, /folder of worker a could not be read/],
    ['a folder that is gone', { folders: { a: [path.join(tmp, 'gone')] } }, /could not be opened \(ENOENT\)/],
    ['a folder that is no full path', { folders: { a: ['lane-a'] } }, /not a full path/],
    ['the shared checkout', { folders: { a: [shared] } }, /not a worktree of its own/],
    ['a folder inside the shared checkout', { folders: { a: [path.join(shared, 'app')] } }, /not a worktree of its own/],
    ['a folder like a submodule', { folders: { a: [sub] } }, /not a worktree of its own/],
    ['a folder with Codex settings of its own', { folders: { a: [treeSettings] } }, /Codex settings of its own/],
    ['a folder name with a control character', { folders: { a: [`${treeA}\n`] } }, /not a full path/],
    ['a plan that can\'t be read', { plan: { repo: REPO } }, /task's plan could not be read/],
    ['a review of a worker that writes nothing', plan(LANE({ files: [] }), REVIEW()), /writes no files, so there is nothing to review/],
    ['a worker missing from the plan', plan(REVIEW()), /lane a, which it waits for, is not a worker/],
    ['a plan lookup that throws', { planOf: () => { throw new Error('plans broke'); } }, /plans broke/],
    ['a folder lookup that throws', { foldersOf: () => { throw new Error('folders broke'); } }, /folders broke/],
  ];
  for (const [label, o, re] of cases) {
    const x = direct(o);
    const st = await x.before();
    const l = await x.s.launch(x.req);
    assert(st.state === 'unreadable' && re.test(st.reason) && l.ok === false && re.test(l.reason) && x.read.length === 0 && x.opened.length === 0, `${label} is refused by name and starts nothing (got ${st.reason})`);
  }
  const twice = direct({ folders: { a: [treeA, treeA + path.sep] } });
  assert((await twice.before()).state === 'ok' && twice.read[0] === treeA, 'one folder named twice is one folder');
  const fixed = direct(plan(LANE(), LANE({ lane_id: 'b' }), REVIEW({ after: ['a', 'b'] })));
  assert((await fixed.before()).state === 'unreadable', 'a review of two workers is refused');
  fixed.opts.plan = { repo: REPO, lanes: [LANE(), REVIEW()] };
  await fixed.before();
  assert((await fixed.s.launch(fixed.req)).ok, 'and starts from the corrected plan, under the same names');
}

async function starts() {
  process.stdout.write('\nWhat the pane runs\n');
  const good = direct();
  await good.before();
  const g = await good.s.launch(good.req);
  assert(g.ok && g.pane_id === 'pane-1' && g.codex_review === true, 'the review starts and is confirmed');

  const { cwd, command, ...rest } = good.opened[0];
  assert(cwd === treeA && command === good.req.codex_review.command && JSON.stringify(rest) === JSON.stringify({ title: cr.CARD_TITLE, task_id: 'task-a', lane_id: 'review', model: 'gpt-5.5', effort: 'high', tier: 1 }), 'the pane\'s start gets every field as asked');
  const again = await good.s.launch(good.req);
  assert(!again.ok && /not read before the review/.test(again.reason) && good.opened.length === 1, 'one read counts for one start');
  const stale = direct();
  await stale.before();
  stale.opts.state = { state: 'unreadable', reason: 'x' };
  await stale.before();
  assert(!(await stale.s.launch(stale.req)).ok && stale.opened.length === 0, 'a good read before a failed one doesn\'t count');

  const unread = direct();
  const u = await unread.s.launch(unread.req);
  assert(!u.ok && /not read before the review/.test(u.reason) && unread.opened.length === 0, 'no start in a folder Mako did not read first');
  const bad = direct({ state: { state: 'unreadable', reason: 'x' } });
  await bad.before();
  assert(!(await bad.s.launch(bad.req)).ok && bad.opened.length === 0, 'nor after a read that failed');
  const moved = direct();
  await moved.before();
  moved.opts.folders.a = [treeB];
  const m = await moved.s.launch(moved.req);
  assert(!m.ok && /not the one Mako read/.test(m.reason) && moved.opened.length === 0, 'nor when the worker\'s folder is another one by then');

  const edits = [
    ['a changed command', (r) => { r.codex_review.command = r.codex_review.command.replace('read-only', 'workspace-write'); }, /not the one Mako builds/],
    ['a longer command', (r) => { r.codex_review.command += '; whoami'; }, /not the one Mako builds/],
    ['another model than the command\'s', (r) => { r.model = 'gpt-5.4'; }, /not the one Mako builds/],
    ['files in another lane\'s folder', (r) => { for (const k of ['brief_file', 'output_file', 'exit_file']) r.codex_review[k] = r.codex_review[k].replace(`${path.sep}review${path.sep}run-1`, `${path.sep}other${path.sep}run-1`); }, /own run folder/],
    ['an output file elsewhere', (r) => { r.codex_review.output_file = path.join(treeA, 'output.md'); }, /own run folder/],
    ['files outside a run folder', (r) => { r.codex_review.brief_file = path.join(treeA, 'brief.md'); }, /not in a run folder/],
    ['a missing file name', (r) => { delete r.codex_review.exit_file; }, /command and files are malformed/],
    ['an extra review field', (r) => { r.codex_review.cwd = shared; }, /command and files are malformed/],
    ['an unknown field', (r) => { r.cwd = shared; }, /unknown field "cwd"/],
    ['a Claude lane', (r) => { r.provider = 'claude'; }, /only a Codex review lane/],
    ['a role', (r) => { r.role = 'builder'; }, /has no role/],
    ['a resume', (r) => { r.resume = true; }, /never resumes/],
    ['a session', (r) => { r.session_id = '00000000-0000-4000-8000-000000000001'; }, /never resumes/],
    ['a malformed tier', (r) => { r.tier = 9; }, /tier is malformed/],
    ['a malformed lane id', (r) => { r.lane_id = '../a'; }, /lane_id is malformed/],
  ];
  for (const [label, edit, re] of edits) {
    const x = direct();
    await x.before();
    const req = structuredClone(x.req);
    edit(req);
    const l = await x.s.launch(req);
    assert(l.ok === false && re.test(l.reason) && x.opened.length === 0, `${label} is refused and starts nothing (got ${l.reason})`);
  }

  const answers = [
    ['another command', (x) => ({ ok: true, pane_id: 'pane-1', command: 'codex', cwd: x.cwd })],
    ['another folder', (x) => ({ ok: true, pane_id: 'pane-1', command: x.command, cwd: shared })],
    ['no command and folder', () => ({ ok: true, pane_id: 'pane-1' })],
  ];
  for (const [label, answer] of answers) {
    const x = direct({ answer });
    await x.before();
    const l = await x.s.launch(x.req);
    assert(l.ok === true && l.pane_id === 'pane-1' && l.codex_review === false, `a pane that answers ${label} is not confirmed as the review`);
  }
  const no = direct({ answer: () => ({ ok: false, reason: 'no window' }) });
  await no.before();
  assert((await no.s.launch(no.req)).reason === 'no window', 'a refused pane gives its reason');
  const silent = direct({ answer: () => undefined });
  await silent.before();
  assert(/no clear answer: a pane may be running/.test((await silent.s.launch(silent.req)).reason), 'a start with no clear answer says a pane may be running');
  const half = direct({ answer: () => ({ pane_id: 'pane-9' }) });
  await half.before();
  assert(/a pane \(pane-9\) may be running/.test((await half.s.launch(half.req)).reason), 'and names the pane when it can');

  const win = direct({ platform: 'win32', answer: (x) => ({ ok: true, pane_id: 'pane-1', command: x.command, cwd: x.cwd.toUpperCase() }) });
  await win.before();
  assert((await win.s.launch(win.req)).codex_review === true, 'on Windows a folder in other letter case is the same folder');
  const lin = direct({ platform: 'linux', answer: (x) => ({ ok: true, pane_id: 'pane-1', command: x.command, cwd: x.cwd.toUpperCase() }) });
  await lin.before();
  assert((await lin.s.launch(lin.req)).codex_review === false, 'elsewhere it is not');

  for (const [label, deps] of [['no root', {}], ['a relative root', { root: 'x' }]]) {
    let threw = false;
    try { createCodexReviewStart({ planOf() {}, foldersOf() {}, readState() {}, open() {}, ...deps }); } catch (e) { threw = e instanceof TypeError; }
    assert(threw, `${label} is refused when it is made`);
  }
}

(async () => {
  try {
    await throughTheCore();
    await folders();
    await starts();
  } catch (e) {
    process.stderr.write(`  ✗ FAIL: ${e && e.stack ? e.stack : e}\n`);
    failed++;
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a leftover temp folder is harmless */ }
  process.stdout.write(`\ncomposer-codex-review-start: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
