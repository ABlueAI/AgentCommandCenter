'use strict';
// Run: node app/renderer/brain-absorb.test.js
// S81 absorb (docs/COMPOSER-V1.md V8): the rule for when a finished task leaves the stage, and what
// the flight does with a drawn node. The flight in the real renderer: brain-app-integration.test.js.
const A = require('./brain-absorb.js');
let passed = 0, failed = 0;
function eq(a, b, label) {
  if (JSON.stringify(a) === JSON.stringify(b)) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; } else { process.stderr.write(`  ✗ FAIL: ${label} (got ${JSON.stringify(a)})\n`); failed += 1; }
}
const HEAD = 'a'.repeat(40);
const pr = (number, state, headRefName = 'claude/x', isCrossRepository = false, headRefOid = HEAD) => ({ number, state, headRefName, isCrossRepository, headRefOid });
const base = { worktree: 'D:\\W\\repo-x\\', repo: 'D:/W/repo', worktrees: [{ path: 'd:/w/repo-x', branch: 'claude/x', head: HEAD }] };
const done = (prs, over) => A.donePrFor(Object.assign({}, base, { prs }, over));

process.stdout.write('\nthe finished PR of a pane\'s branch\n');
eq(done([pr(5, 'MERGED')]), { number: 5, state: 'MERGED' }, 'a merged PR on the pane\'s own branch');
eq(done([pr(5, 'CLOSED')]), { number: 5, state: 'CLOSED' }, 'a closed one too');
eq(done([pr(5, 'MERGED'), pr(3, 'OPEN')]), null, 'an open PR on the branch means the work goes on');
eq(done([pr(5, 'MERGED'), pr(9, 'CLOSED')]), { number: 9, state: 'CLOSED' }, 'the newest of several');
eq(done([pr(5, 'MERGED', 'claude/y'), pr(6, 'MERGED', 'claude/x', true)]), null, 'another branch, or a fork\'s branch of the same name, never counts');
eq([done([pr(5, 'MERGED', 'claude/x', false, 'b'.repeat(40))]), done([pr(5, 'MERGED', 'claude/x', false, '')], { worktrees: [{ path: 'd:/w/repo-x', branch: 'claude/x', head: '' }] })], [null, null], 'a folder with newer commits than its merged PR has unfinished work: none; nor without a known commit');
eq([done(null), done([pr(5, 'MERGED')], { worktree: '' }), done([pr(5, 'MERGED')], { worktree: 'D:/W/repo' }), done([pr(5, 'MERGED')], { worktrees: [] })], [null, null, null, null], 'no PR list, no folder, the project\'s own folder, or a folder not listed: none');
eq([A.repoName('https://github.com/ABlueAI/AgentCommandCenter'), A.repoName('https://github.com/a/b.git'), A.repoName('https://example.com/a/b'), A.repoName(undefined)], ['ABlueAI/AgentCommandCenter', 'a/b', '', ''], 'the project\'s owner/name from its GitHub address only');

process.stdout.write('\none read, and what the next one keeps\n');
{
  const panes = [['p1', 'D:/W/repo-x'], ['p2', 'D:/Other/thing-1']];
  const ask = (over) => { const r = A.finished(Object.assign({}, base, { panes, prs: [pr(5, 'MERGED')], worktreesListed: true, prsNote: '', refreshFailed: false, name: 'a/b' }, over)); return [Array.from(r.found.keys()), r.why, r.quiet]; };
  eq(ask(), [['p1'], '', false], 'the finished panes of the selected project');
  eq(ask({ prsNote: 'Open PRs are missing' }), [['p1'], 'prs-incomplete', false], 'a PR list main says is short decides nothing: an open PR may be missing from it');
  eq([ask({ refreshFailed: true })[1], ask({ name: '' })[1], ask({ prs: null }).slice(1), ask({ worktreesListed: false }).slice(1)], ['agents-not-read', 'no-github-link', ['not-read-yet', true], ['not-read-yet', true]], 'nor does a failed agent read, a project with no GitHub address, or lists not read yet (quietly)');
  const five = { number: 5, state: 'MERGED' }, eight = { number: 8, state: 'CLOSED' };
  const next = (over) => Array.from(A.settle(Object.assign({ kept: new Map([['p1', five], ['p2', eight], ['gone', five]]), panes, worktrees: base.worktrees, found: new Map([['p1', five]]), noted: [5] }, over)).keys());
  eq(next(), ['p1', 'p2'], 'a noted one is finished, another project\'s open pane keeps its answer, a closed pane is forgotten');
  eq(next({ noted: [] }), ['p2'], 'a good read that finds no note takes it back');
  eq(next({ found: new Map() }), ['p2'], 'and so does work that goes on');
}

process.stdout.write('\nwhen a task leaves the stage\n');
const task = (over) => Object.assign({ id: 'p1', status: 'turn ended', state: 'ended', stalled: false }, over);
const noted = new Map([['p1', { number: 5, state: 'MERGED', readAt: 100 }]]);
eq([A.absorbs(task(), noted, null, 101), A.absorbs(task(), noted, null, undefined)], [false, false], 'its folder was read before it went quiet, or that moment is unknown: it stays');
eq(A.absorbs(task(), noted, null, 100), true, 'its PR is finished, its note is written and its turn ended');
eq(A.absorbs(task({ status: 'idle', state: 'idle' }), noted, null, 50), true, 'or its pane is idle');
eq(A.absorbs(task(), new Map(), null, 50), false, 'no note written yet: it stays');
eq(A.absorbs(task(), noted, 'p1', 50), false, 'Blue has its card open: it stays');
for (const [status, state, more] of [['working', 'working'], ['attention', 'needs'], ['failed', 'needs'], ['unknown', 'idle'], ['turn ended', 'held'], ['turn ended', 'ended', { receiptFailed: true }], ['idle', 'needs', { stalled: true }], ['exited', 'exited']]) {
  eq(A.absorbs(task(Object.assign({ status, state }, more)), noted, null, 50), false, `${status} / ${state}${more ? ` ${JSON.stringify(more)}` : ''}: it stays`);
}
eq(A.absorbedWord({ number: 5, state: 'CLOSED' }), 'PR #5 closed, note written: into the shark', 'the Activity list says why the node went');

process.stdout.write('\nthe flight\n');
{
  const calls = [];
  const field = { clientWidth: 1000, clientHeight: 400, kids: [], getBoundingClientRect: () => ({ left: 10, top: 20 }), appendChild(c) { c.parentNode = field; this.kids.push(c); }, removeChild(c) { this.kids.splice(this.kids.indexOf(c), 1); c.parentNode = null; } };
  const attrs = {};
  const copy = { style: {}, removeAttribute: (a) => { attrs[a] = null; }, setAttribute: (a, v) => { attrs[a] = v; }, animate: (frames, opts) => { const run = { frames, opts }; calls.push(run); return run; } };
  const node = { offsetWidth: 100, offsetHeight: 40, getBoundingClientRect: () => ({ left: 110, top: 70 }), cloneNode: () => copy };
  const doc = { createElement: () => null };
  eq(A.fly({ doc, field, node, reduced: false }) === copy, true, 'a copy of the node is laid over it');
  eq([copy.className, copy.style.cssText, attrs['aria-hidden'], attrs['data-task'], attrs.tabindex], ['mk-absorb', 'left:100px;top:50px;width:100px;', 'true', null, '-1'], 'where it stood, and out of the reach of clicks, Find and the keyboard');
  const end = calls[0].frames[calls[0].frames.length - 1];
  eq(end, { transform: 'translate(350px, 110px) scale(0.12)', opacity: 0 }, 'it ends small and faded at the middle of the shark');
  calls[0].onfinish();
  eq(field.kids.length, 0, 'and the copy is gone when it lands');
  A.fly({ doc, field, node, reduced: true });
  eq([calls[1].frames, calls[1].opts.duration], [[{ opacity: 1 }, { opacity: 0 }], A.FADE_MS], 'with less motion asked for, it only fades');
  calls[1].oncancel();
  eq([field.kids.length, A.fly({ doc, field, node: null }), A.fly({ doc, field: Object.assign({}, field, { clientWidth: 0 }), node })], [0, null, null], 'no drawn node, or a hidden tab: nothing is drawn');
}
process.stdout.write(`\nbrain-absorb: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
