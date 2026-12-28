// S81 (docs/COMPOSER-V1.md V8, S6): a merged or closed task, once its vault note is written, flies
// into the shark and fades. This file holds the rule for when, and the flight itself; brain-stage.js
// calls both. The task stays in the stage's history, so Ctrl+F still finds it, and the merge stays
// in the merged-work history. Nothing here closes a pane, sends a key or writes a file.
//
// THE RULE. A task leaves the stage when all of these hold:
//   * the newest PR on its own branch is merged or closed, and no PR on that branch is open;
//   * main found that PR's note in the vault (vault-task-notes.js). A vault that can't be read, or no
//     note yet, keeps the task on the stage;
//   * its pane has nothing going on: its turn ended, or it is idle. Working, needing Blue, held,
//     stalled, failed or unknown keeps it;
//   * Blue isn't looking at it: the task whose In-focus card is open stays until he leaves the card.
// It comes back by itself when its pane works, asks or fails again.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ccBrainAbsorb = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const FLY_MS = 1100;
  const FADE_MS = 400; // reduced motion: the node fades where it stands
  const SHARK_AT = { x: 0.5, y: 0.45 }; // where the stage's lines start: the middle of the shark
  const QUIET = new Set(['idle', 'turn ended']); // pane-status words (brain-stage.js FROM_PANE_STATUS)

  function folderKey(p) { return typeof p === 'string' ? p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : ''; }

  // The finished PR of the branch in a pane's own worktree: { number, state } or null. An open PR on
  // the branch, however old, means the work goes on. The project's own folder is never a task's.
  function donePrFor(input) {
    const { worktree, repo, worktrees, prs } = input || {};
    const key = folderKey(worktree);
    if (!key || !folderKey(repo) || key === folderKey(repo) || !Array.isArray(prs)) return null;
    const wt = (Array.isArray(worktrees) ? worktrees : []).find((w) => w && folderKey(w.path) === key);
    if (!wt || typeof wt.branch !== 'string' || !wt.branch || wt.branch === '(detached)') return null;
    const mine = prs.filter((p) => p && p.headRefName === wt.branch && p.isCrossRepository !== true && Number.isInteger(p.number) && p.number > 0);
    if (!mine.length || mine.some((p) => p.state === 'OPEN')) return null;
    const newest = mine.reduce((a, b) => (b.number > a.number ? b : a));
    return newest.state === 'MERGED' || newest.state === 'CLOSED' ? { number: newest.number, state: newest.state } : null;
  }

  // "owner/name" from the project's GitHub address, as vault-task-notes.js takes it, or ''.
  function repoName(githubUrl) {
    const m = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(typeof githubUrl === 'string' ? githubUrl.trim() : '');
    return m ? m[1] : '';
  }

  // Whether a task leaves the stage. done: Map(pane id -> { number, state }), the finished PRs whose
  // note main found.
  function absorbs(task, done, focusId) {
    return !!task && done instanceof Map && done.has(task.id) && task.id !== focusId
      && QUIET.has(task.status) && task.stalled !== true && (task.state === 'idle' || task.state === 'ended') && task.receiptFailed !== true;
  }

  // The words for the Activity list, so a node that left the stage is never a mystery.
  function absorbedWord(pr) { return `PR #${pr.number} ${pr.state === 'MERGED' ? 'merged' : 'closed'}, note written: into the shark`; }

  /**
   * The flight: a copy of the task's node, laid over it, moves to the shark, shrinks and fades. The
   * copy can't be clicked or reached by keyboard and removes itself. node: the drawn node, or null
   * (the tab hidden, or the task folded into a group), and then nothing is drawn. reduced: Windows
   * asks for less motion, so it only fades. Returns the copy, or null.
   */
  function fly(opts) {
    const { doc, field, node, reduced } = opts || {};
    if (!node || !field || !doc || typeof doc.createElement !== 'function') return null;
    const W = field.clientWidth, H = field.clientHeight, w = node.offsetWidth, hgt = node.offsetHeight;
    if (!(W > 0 && H > 0 && w > 0 && hgt > 0) || typeof node.cloneNode !== 'function') return null;
    const f = field.getBoundingClientRect(), n = node.getBoundingClientRect();
    const left = n.left - f.left, top = n.top - f.top;
    const copy = node.cloneNode(true);
    for (const a of ['id', 'data-task', 'data-x', 'aria-label', 'title']) copy.removeAttribute(a);
    copy.className = 'mk-absorb';
    copy.setAttribute('aria-hidden', 'true');
    copy.setAttribute('tabindex', '-1');
    copy.style.cssText = `left:${left}px;top:${top}px;width:${w}px;`;
    field.appendChild(copy);
    const gone = () => { if (copy.parentNode) copy.parentNode.removeChild(copy); };
    if (typeof copy.animate !== 'function') { gone(); return null; }
    const to = `translate(${SHARK_AT.x * W - (left + w / 2)}px, ${SHARK_AT.y * H - (top + hgt / 2)}px)`;
    const frames = reduced ? [{ opacity: 1 }, { opacity: 0 }]
      : [{ transform: 'translate(0px, 0px) scale(1)', opacity: 1 }, { opacity: 0.95, offset: 0.6 }, { transform: `${to} scale(0.12)`, opacity: 0 }];
    const run = copy.animate(frames, { duration: reduced ? FADE_MS : FLY_MS, easing: reduced ? 'linear' : 'cubic-bezier(0.5, 0, 0.75, 0.4)', fill: 'forwards' });
    run.onfinish = gone;
    run.oncancel = gone;
    return copy;
  }

  return { donePrFor, repoName, absorbs, absorbedWord, fly, FLY_MS, FADE_MS };
});
