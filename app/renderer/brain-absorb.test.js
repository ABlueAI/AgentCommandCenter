'use strict';
// Run: node app/renderer/brain-absorb.test.js
// S81 absorb (docs/COMPOSER-V1.md V8): the rule for when a finished task leaves the stage, and what
// the flight does with a drawn node. The flight in the real renderer: brain-app-integration.test.js.
const A = require('./brain-absorb.js');
let passed = 0, failed = 0;
function eq(a, b, label) {
  if (JSON.stringify(a) === JSON.stringify(b)) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; } else { process.stderr.write(`  ✗ FAIL: ${label} (got ${JSON.stringify(a)})\n`); failed += 1; }
}
const pr = (number, state, headRefName = 'claude/x', isCrossRepository = false) => ({ number, state, headRefName, isCrossRepository });
const base = { worktree: 'D:\\W\\repo-x\\', repo: 'D:/W/repo', worktrees: [{ path: 'd:/w/repo-x', branch: 'claude/x' }] };
const done = (prs, over) => A.donePrFor(Object.assign({}, base, { prs }, over));

process.stdout.write('\nthe finished PR of a pane\'s branch\n');
eq(done([pr(5, 'MERGED')]), { number: 5, state: 'MERGED' }, 'a merged PR on the pane\'s own branch');
eq(done([pr(5, 'CLOSED')]), { number: 5, state: 'CLOSED' }, 'a closed one too');
eq(done([pr(5, 'MERGED'), pr(3, 'OPEN')]), null, 'an open PR on the branch means the work goes on');
eq(done([pr(5, 'MERGED'), pr(9, 'CLOSED')]), { number: 9, state: 'CLOSED' }, 'the newest of several');
eq(done([pr(5, 'MERGED', 'claude/y'), pr(6, 'MERGED', 'claude/x', true)]), null, 'another branch, or a fork\'s branch of the same name, never counts');
eq([done(null), done([pr(5, 'MERGED')], { worktree: '' }), done([pr(5, 'MERGED')], { worktree: 'D:/W/repo' }), done([pr(5, 'MERGED')], { worktrees: [] })], [null, null, null, null], 'no PR list, no folder, the project\'s own folder, or a folder not listed: none');
eq([A.repoName('https://github.com/ABlueAI/AgentCommandCenter'), A.repoName('https://github.com/a/b.git'), A.repoName('https://example.com/a/b'), A.repoName(undefined)], ['ABlueAI/AgentCommandCenter', 'a/b', '', ''], 'the project\'s owner/name from its GitHub address only');

process.stdout.write('\nwhen a task leaves the stage\n');
const task = (over) => Object.assign({ id: 'p1', status: 'turn ended', state: 'ended', stalled: false }, over);
const noted = new Map([['p1', { number: 5, state: 'MERGED' }]]);
eq(A.absorbs(task(), noted, null), true, 'its PR is finished, its note is written and its turn ended');
eq(A.absorbs(task({ status: 'idle', state: 'idle' }), noted, null), true, 'or its pane is idle');
eq(A.absorbs(task(), new Map(), null), false, 'no note written yet: it stays');
eq(A.absorbs(task(), noted, 'p1'), false, 'Blue has its card open: it stays');
for (const [status, state, more] of [['working', 'working'], ['attention', 'needs'], ['failed', 'needs'], ['unknown', 'idle'], ['turn ended', 'held'], ['turn ended', 'ended', { receiptFailed: true }], ['idle', 'needs', { stalled: true }], ['exited', 'exited']]) {
  eq(A.absorbs(task(Object.assign({ status, state }, more)), noted, null), false, `${status} / ${state}${more ? ` ${JSON.stringify(more)}` : ''}: it stays`);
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
