'use strict';
// Run: node app/renderer/branch-status-view.test.js
//
// S47 piece 3: what an agent's branch status line and tooltip say for each answer from main.

const { describeBranchStatus, loadingView, errorView, createBranchStatusPoller, sliceWhole, STATE, ERROR_WORDS } = require('./branch-status-view');
const mainSliceWhole = require('../slice-whole').sliceWhole;

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const ok = (extra) => Object.assign({
  ok: true, head: 'claude/s47', detached: false, upstream: 'origin/claude/s47', ahead: 0, behind: 0,
  staged: 0, unstaged: 0, untracked: 0, conflicted: 0, changed: 0,
}, extra || {});

{
  const v = describeBranchStatus(ok());
  assert(v.state === STATE.CLEAN && v.text === 'in sync · clean', 'in sync and clean');
  assert(/Branch: claude\/s47/.test(v.title) && /0 commits ahead, 0 commits behind/.test(v.title), 'tooltip names the branch and ahead/behind');
}
{
  const v = describeBranchStatus(ok({ ahead: 2, behind: 1, changed: 3, staged: 1, unstaged: 1, untracked: 1 }));
  assert(v.state === STATE.CHANGED && v.text === '↑2 ↓1 · 3 changed', 'ahead, behind and changed: "↑2 ↓1 · 3 changed"');
  assert(/1 staged, 1 not staged, 1 untracked, 0 in conflict/.test(v.title), 'tooltip splits the changed files');
  assert(/2 commits ahead, 1 commit behind/.test(v.title), 'tooltip: singular and plural');
}
{
  assert(describeBranchStatus(ok({ ahead: 4 })).text === '↑4 · clean', 'ahead only');
  assert(describeBranchStatus(ok({ behind: 5 })).text === '↓5 · clean', 'behind only');
}
{
  const v = describeBranchStatus(ok({ upstream: null, ahead: null, behind: null }));
  assert(v.text === 'no upstream · clean' && /No upstream branch/.test(v.title), 'no upstream');
}
{
  const v = describeBranchStatus(ok({ ahead: null, behind: null }));
  assert(v.text === 'upstream gone · clean' && /no longer exists/.test(v.title), 'upstream named but gone');
}
{
  const v = describeBranchStatus(ok({ detached: true, head: null, upstream: null, ahead: null, behind: null }));
  assert(v.text === 'detached · clean' && /detached HEAD/.test(v.title), 'detached HEAD');
}
{
  const v = describeBranchStatus(ok({ conflicted: 2, changed: 3, unstaged: 1 }));
  assert(v.state === STATE.CONFLICT && v.text === 'in sync · 2 conflicts · 3 changed', 'conflicts win the state and are named');
}
for (const [label, res, reason] of [
  ['git failed', { ok: false, error: 'git-status-failed', detail: 'fatal: not a git repository' }, /git status failed\nfatal: not a git repository/],
  ['not authorized', { ok: false, error: 'not-authorized' }, /not in Mako’s list of repos and worktrees/],
  ['a launcher-check reason', { ok: false, error: 'forbidden-char' }, /a character Mako refuses/],
  ['listing failed', { ok: false, error: 'enumeration-failed', detail: 'git-worktree-list C:\\r: fatal' }, /could not list the repos[^\n]*\ngit-worktree-list/],
  ['a folder Mako is removing', { ok: false, error: 'agent-being-removed' }, /Mako is removing this agent/],
  ['unknown reason', { ok: false, error: 'something-new' }, /something-new/],
  ['no answer', undefined, /no answer/],
  ['ok but a count missing', { ok: true, head: 'b', staged: 0 }, /could not read/],
  ['ok but a negative count', ok({ changed: -1 }), /could not read/],
  ['ok is truthy but not true', Object.assign(ok(), { ok: 1 }), /unknown/],
]) {
  const v = describeBranchStatus(res);
  assert(v.state === STATE.ERROR && v.text === 'status unavailable' && reason.test(v.title), `${label}: "status unavailable", never clean`);
}
{
  assert(loadingView().state === STATE.LOADING, 'loading view');
  assert(errorView({ error: 'ipc-failed', detail: 'x' }).title === 'Branch status unavailable: Mako could not ask its main process\nx', 'ipc failure words');
}
{
  const evil = '<img src=x onerror=alert(1)>';
  const v = describeBranchStatus(ok({ head: evil, upstream: 'origin/' + evil }));
  assert(v.title.includes(evil), 'a hostile branch name stays literal text in the view (agent-dom places it with textContent)');
}

{
  // Issue #366: every reason branch-status.js can give has plain words, the config check included.
  const { REASON } = require('../branch-status');
  for (const r of Object.values(REASON)) assert(typeof ERROR_WORDS[r] === 'string' && !ERROR_WORDS[r].includes(r), `branch-status's ${r} has plain words`);
}
// folderRefusal: main's codes in words, for the message on screen.
{
  const { folderRefusal } = require('./branch-status-view.js');
  const said = folderRefusal('cwd-forbidden-char', "C:\\work\\Client's site");
  assert(/the path has a character Mako refuses \( % & /.test(said) && said.includes("C:\\work\\Client's site") && /in any folder of this path/.test(said) && /not an agent’s own folder/.test(said),
    'a pane refused over a sign in its path: the signs, the path, that a folder above can have it, and never to rename an agent folder');
  assert(/run: git worktree repair/.test(said) && /pick the project again/.test(said), 'and how the agents keep Git after the rename, and that the project must be picked again');
  assert(folderRefusal('forbidden-char', 'x') === folderRefusal('cwd-forbidden-char', 'x'), 'New agent, whose code has no prefix, gets the same words');
  assert(/the folder is missing/.test(folderRefusal('cwd-unresolved-path')) && !/Rename/.test(folderRefusal('cwd-unresolved-path')), 'another folder refusal gets its own words and no renaming advice');
  assert(/on a network/.test(folderRefusal('network-path', '\\\\pc\\x')) && /too long/.test(folderRefusal('invalid-working-directory', 'x')), 'the first launch check’s codes, which have no prefix, are said too');
  assert(/\(constructor\)/.test(folderRefusal('cwd-constructor')), 'a code with no words is shown as it is');
  assert(['cwd-home-unresolved', 'cwd-home-not-a-directory'].every((r) => /Windows home folder/.test(folderRefusal(r))), 'a home-folder fault is not reported as a bad folder');
  assert(['cwd-authorization-failed', 'cwd-reviewer-check-failed', 'cwd-enumeration-failed'].every((r) => /could not check/.test(folderRefusal(r, 'x'))), 'nor is a fault of Mako’s own check');
  assert(['fenced-cwd-missing', 'fenced-cwd-outside-outputs-sandbox'].every((r) => /its own work folder/.test(folderRefusal(r))), 'nor Mako’s own folder for a fenced role');
  assert([undefined, null, '', 'spawn-failed', 'worktree-creation-failed', 'blank'].every((r) => folderRefusal(r, 'x') === null), 'a refusal that is not about the folder is left to the caller');
}
// openerRefusal: Open in VS Code and Open Terminal (issue #1277).
{
  const { openerRefusal, folderRefusal } = require('./branch-status-view.js');
  assert(openerRefusal('VS Code', { ok: false, reason: 'forbidden-char', folder: true }, '/w/a & b') === `VS Code did not open.\n\n${folderRefusal('cwd-forbidden-char', '/w/a & b')}`,
    'a refused folder gets the same words as a pane');
  assert(/could not check/.test(openerRefusal('VS Code', { ok: false, reason: 'enumeration-failed', folder: true }, 'x')), 'a fault of Mako’s own check is not called a bad folder');
  const semi = openerRefusal('Terminal', { ok: false, reason: 'terminal-forbidden-char U+003B' }, '/w/a;b');
  assert(/the character ;,/.test(semi) && semi.includes('/w/a;b') && /inside Mako works/.test(semi) && !/Rename/.test(semi), 'Open Terminal names the sign and the way that works, and asks for no renaming');
  assert(/could not find the program/.test(openerRefusal('VS Code', { ok: false, reason: 'code-not-found' }, 'x')), 'a missing program is said');
  assert(/unknown error/.test(openerRefusal('VS Code', undefined, 'x')), 'no answer still gives a message');
  // Every reason Open Terminal can give for a sign is turned into that sign.
  const { TERMINAL_FORBIDDEN_DIR_CHARS, checkTerminalDir } = require('../launchers');
  assert(TERMINAL_FORBIDDEN_DIR_CHARS.every((c) => openerRefusal('Terminal', checkTerminalDir(`/w/a${c}b`)).includes(`the character ${c},`)), 'every sign Open Terminal refuses is shown as itself');
}
for (const r of ['not-a-string', 'blank', 'too-long', 'control-char', 'forbidden-char', 'not-absolute', 'traversal']) {
  assert(typeof ERROR_WORDS[r] === 'string' && !ERROR_WORDS[r].includes(r), `the launcher check's ${r} has plain words`);
}

async function pollerTests() {
  const OK = (head) => ({ ok: true, head, detached: false, upstream: null, ahead: null, behind: null, staged: 0, unstaged: 0, untracked: 0, conflicted: 0, changed: 0 });
  const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
  {
    const asked = [], applied = [], logs = [];
    const g = gate();
    const poller = createBranchStatusPoller({
      ask: async (paths) => { asked.push(paths); if (asked.length === 1) await g.p; return paths.map(OK); },
      apply: (p, v) => applied.push(p + '=' + v.text), log: (l) => logs.push(l), maxBatch: 2,
    });
    const first = poller.refresh(['a', 'b', 'c']);
    assert(poller.isRunning(), 'a refresh is running while its answer is pending');
    poller.refresh(['x']);
    poller.refresh(['y', 'z']);
    assert(asked.length === 1, 'refreshes asked for meanwhile do not start a second ask');
    g.open();
    await first;
    assert(JSON.stringify(asked) === JSON.stringify([['a', 'b'], ['c'], ['y', 'z']]), 'batches of maxBatch, then one queued refresh with the newest paths (the older queued one dropped)');
    assert(applied.join(',') === 'a=no upstream · clean,b=no upstream · clean,c=no upstream · clean,y=no upstream · clean,z=no upstream · clean', 'every path gets its view applied');
    assert(!poller.isRunning() && logs.length === 0, 'done, nothing logged');
  }
  {
    const applied = [], logs = [];
    let mode = 'err';
    const poller = createBranchStatusPoller({
      ask: async (paths) => {
        if (mode === 'reject') throw new Error('worktree-branch-status refused: untrusted-sender');
        if (mode === 'notarray') return { nope: true };
        if (mode === 'err') return paths.map(() => ({ ok: false, error: 'git-status-failed', detail: 'fatal: x' }));
        return paths.map(OK);
      },
      apply: (p, v) => applied.push(v), log: (l) => logs.push(l),
    });
    await poller.refresh(['a']);
    await poller.refresh(['a']);
    assert(logs.length === 1 && /git-status-failed \(fatal: x\)/.test(logs[0]), 'the same failure twice is logged once, with its detail');
    mode = 'reject';
    await poller.refresh(['a']);
    assert(logs.length === 2 && /ipc-failed \(worktree-branch-status refused: untrusted-sender\)/.test(logs[1]), 'a rejected ask is logged with its message');
    assert(applied[applied.length - 1].state === STATE.ERROR && /untrusted-sender/.test(applied[applied.length - 1].title), 'and shown as unavailable with the reason');
    mode = 'notarray';
    await poller.refresh(['a']);
    assert(applied[applied.length - 1].state === STATE.ERROR && logs.length === 3, 'an answer that is not a list is unavailable, never clean');
    mode = 'ok';
    await poller.refresh(['a']);
    assert(applied[applied.length - 1].state === STATE.CLEAN, 'a later good answer clears it');
    mode = 'err';
    await poller.refresh(['a']);
    assert(logs.length === 4, 'after a good answer, the same failure is logged again');
  }
  {
    // Issue #639: a failure message cut at 300 code units inside an emoji keeps no lone half.
    const applied = [], logs = [];
    const message = 'x'.repeat(299) + '\u{1F600}' + 'tail';
    const poller = createBranchStatusPoller({
      ask: async () => { throw new Error(message); },
      apply: (p, v) => applied.push(v), log: (l) => logs.push(l),
    });
    await poller.refresh(['a']);
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    assert(logs.length === 1 && logs[0].includes(`(${'x'.repeat(299)})`) && !lone.test(logs[0]), 'a cut inside an emoji drops the whole emoji from the logged failure');
    assert(applied[0].title.endsWith('\n' + 'x'.repeat(299)) && !lone.test(applied[0].title) && !applied[0].title.includes('\u{1F600}'), 'and from the shown reason, which keeps the cut text');
  }
  {
    let threw = false;
    const poller = createBranchStatusPoller({ ask: async () => [], apply: () => { throw new Error('dom'); }, log: () => {} });
    try { await poller.refresh(['a']); } catch { threw = true; }
    assert(threw && !poller.isRunning(), 'a throwing apply propagates (to the unhandledrejection listener) and the poller is not left stuck');
  }
}

{
  // Issue #639: the renderer's copy of sliceWhole gives what app/slice-whole.js gives.
  const samples = ['', 'abc', 'ab\u{1F600}', 'a\u{1F600}b', '\u{1F600}\u{1F600}', 'é😀日本'];
  let same = true;
  for (const text of samples) for (let max = 0; max <= text.length + 1; max++) {
    if (sliceWhole(text, max) !== mainSliceWhole(text, max)) same = false;
  }
  assert(same, 'the view\'s sliceWhole agrees with app/slice-whole.js at every cut');
  assert(sliceWhole('a\u{1F600}', 2) === 'a', 'a cut after a high surrogate drops it');
}

pollerTests().then(() => {
process.stdout.write(`\nbranch-status-view: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
}, (e) => { process.stderr.write(`  x FAIL: unexpected error: ${(e && e.stack) || e}\n`); process.exit(1); });
