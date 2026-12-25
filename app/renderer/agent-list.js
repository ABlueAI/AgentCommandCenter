'use strict';
// S73: how the control room's agent list is organised. PURE: no DOM, no IPC, no clock of its own.
// app.js feeds it the worktrees main listed (each with main's stored record, if Mako created it),
// the cached pull-request data for the repo, and the live panes; it returns the model the safe DOM
// builders in agent-dom.js draw. Dual browser-<script> / CommonJS module (like agent-dom.js), so every
// rule here is unit-tested in plain node (agent-list.test.js).
//
// A worktree with a live pane (not exited) is always live, whatever group it would fall in below.
// Otherwise the groups, in order of precedence (the first that matches wins):
//   1. "Other apps"  the worktree's path has a `.codex/worktrees` or `.claude/worktrees` segment
//                    (either slash, any case): worktrees the Codex app or the Claude app made.
//                    Sub-groups "Codex" and "Claude".
//   2. "Finished"    merged work, on precise evidence only: a MERGED pull request whose head commit
//                    is exactly this worktree's HEAD, and whose head branch is this worktree's branch
//                    (a detached worktree matches on the commit alone). A brand-new branch with no
//                    commits of its own is never anyone's merged head, so it is never "finished".
//   3. "Automatic"   routine, runner and sweeper runs: AUTOMATIC_PATTERNS below, or a stored record
//                    marked automatic.
//   4. Live          everything else, as "Needs you", then "Working", then "Idle":
//                    needs you  a live pane on it is waiting for input (pane status "needs you" or
//                               "turn ended") or failed, or its branch has an open, non-draft PR
//                               (ready for review);
//                    working    a live pane on it, not needing you;
//                    idle       no live pane.
// At most MAX_VISIBLE_LIVE live rows show; the rest scroll inside the list (Blue, 2026-12-03:
// "should not show more than 8").

(function (root) {
  const MAX_VISIBLE_LIVE = 8;

  // Builder's reading (S73): branch names the automatic routines use. docs/SWEEPER.md names the
  // sweeper's status branch `claude/sweeper-status-<date>`, docs/RUNNER.md the runner's
  // `claude/runner-status-<date>`; "routine" covers any other scheduled Claude or Codex routine that
  // names its branch that way, and Dependabot's branches start `dependabot/`. Matched against the
  // branch, case-insensitively, and nothing else.
  const AUTOMATIC_PATTERNS = Object.freeze([
    Object.freeze({ id: 'sweeper', re: /^(?:claude|codex)\/sweeper-/i, what: 'PR sweeper runs (claude/sweeper-…, codex/sweeper-…)' }),
    Object.freeze({ id: 'runner', re: /^(?:claude|codex)\/runner-/i, what: 'runner runs (claude/runner-…, codex/runner-…)' }),
    Object.freeze({ id: 'routine', re: /^(?:claude|codex)\/routine-/i, what: 'other scheduled routines (claude/routine-…, codex/routine-…)' }),
    Object.freeze({ id: 'dependabot', re: /^dependabot\//i, what: 'Dependabot (dependabot/…)' }),
  ]);

  const OTHER_APP_RE = Object.freeze({
    codex: /(^|[\\/])\.codex[\\/]worktrees([\\/]|$)/i,
    claude: /(^|[\\/])\.claude[\\/]worktrees([\\/]|$)/i,
  });

  const STATUS = Object.freeze({ NEEDS: 'needs', WORKING: 'working', IDLE: 'idle' });
  const STATUS_ORDER = [STATUS.NEEDS, STATUS.WORKING, STATUS.IDLE];
  const STATUS_LABEL = Object.freeze({ needs: 'Needs you', working: 'Working', idle: 'Idle' });
  // Pane-status words (pane-status-badge.js) that mean the pane waits on Blue or failed.
  const NEEDS_PANE_STATES = new Set(['attention', 'turn ended', 'failed']);

  const GROUP = Object.freeze({ AUTOMATIC: 'automatic', OTHER: 'other', FINISHED: 'finished' });
  const GROUP_ORDER = [GROUP.AUTOMATIC, GROUP.OTHER, GROUP.FINISHED];
  const GROUP_LABEL = Object.freeze({ automatic: 'Automatic', other: 'Other apps', finished: 'Finished' });
  const OTHER_SUB_LABEL = Object.freeze({ codex: 'Codex', claude: 'Claude' });
  const PROVIDER_LABEL = Object.freeze({ claude: 'Claude', codex: 'Codex' });

  const TITLE_MAX = 60;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Windows paths compare without case and with either slash; git prints C:/x, path.join prints C:\x.
  function pathKey(p) {
    if (typeof p !== 'string') return '';
    let s = p.replace(/\\/g, '/').replace(/\/+$/, '');
    if (/^[A-Za-z]:\//.test(s) || s.startsWith('//')) s = s.toLowerCase();
    return s;
  }

  function otherAppOf(p) {
    if (typeof p !== 'string') return null;
    if (OTHER_APP_RE.codex.test(p)) return 'codex';
    if (OTHER_APP_RE.claude.test(p)) return 'claude';
    return null;
  }

  function automaticPatternOf(branch) {
    if (typeof branch !== 'string') return null;
    const hit = AUTOMATIC_PATTERNS.find((pat) => pat.re.test(branch));
    return hit ? hit.id : null;
  }

  // PRs indexed by head branch, the newest first. Anything malformed is skipped (main already checked
  // the shape; this only guards the model).
  function indexPrs(prs) {
    const byBranch = new Map();
    if (!Array.isArray(prs)) return byBranch;
    for (const pr of prs) {
      if (!pr || typeof pr.headRefName !== 'string' || !Number.isInteger(pr.number)) continue;
      const list = byBranch.get(pr.headRefName) || [];
      list.push(pr);
      byBranch.set(pr.headRefName, list);
    }
    for (const list of byBranch.values()) list.sort((a, b) => b.number - a.number);
    return byBranch;
  }

  function isDetached(wt) { return !wt.branch || wt.branch === '(detached)'; }

  // The merged PR that proves this worktree is finished, or null.
  function mergedPrOf(wt, prIndex, prs) {
    if (typeof wt.head !== 'string' || !/^[0-9a-f]{40}$/.test(wt.head)) return null;
    if (isDetached(wt)) {
      return (Array.isArray(prs) ? prs : []).find((pr) => pr && pr.state === 'MERGED' && pr.headRefOid === wt.head) || null;
    }
    return (prIndex.get(wt.branch) || []).find((pr) => pr.state === 'MERGED' && pr.headRefOid === wt.head) || null;
  }

  // The PR whose title names the row: open first, then merged, then closed; newest first.
  function titlePrOf(wt, prIndex) {
    if (isDetached(wt)) return null;
    const list = prIndex.get(wt.branch) || [];
    return list.find((pr) => pr.state === 'OPEN') || list.find((pr) => pr.state === 'MERGED') || list[0] || null;
  }

  function openReadyPrOf(wt, prIndex) {
    if (isDetached(wt)) return null;
    return (prIndex.get(wt.branch) || []).find((pr) => pr.state === 'OPEN' && pr.isDraft === false) || null;
  }

  // Live panes on this worktree: [{ cli, status }] (status is the pane-status word, or '').
  function panesOn(wt, panes) {
    const key = pathKey(wt.path);
    return (Array.isArray(panes) ? panes : []).filter((p) => p && p.live && pathKey(p.worktree) === key);
  }

  /**
   * providerOf(wt, record, panesHere) -> 'claude' | 'codex' | null
   * The stored record's CLI > the other-app path > the branch prefix > the CLI of the live panes on it
   * (only when they agree) > none. Never a guess: a Gemini record or mixed panes give no badge.
   */
  function providerOf(wt, record, panesHere) {
    if (record && typeof record.provider === 'string') return PROVIDER_LABEL[record.provider] ? record.provider : null;
    const app = otherAppOf(wt.path);
    if (app) return app;
    const m = typeof wt.branch === 'string' ? /^(claude|codex)\//i.exec(wt.branch) : null;
    if (m) return m[1].toLowerCase();
    const clis = new Set((panesHere || []).map((p) => p.cli).filter((c) => c === 'claude' || c === 'codex'));
    return clis.size === 1 ? [...clis][0] : null;
  }

  function shortTitle(text) {
    const t = String(text).replace(/\s+/g, ' ').trim();
    return t.length > TITLE_MAX ? t.slice(0, TITLE_MAX - 1) + '…' : t;
  }

  function formatDate(iso, now) {
    const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
    if (Number.isNaN(t)) return null;
    const d = new Date(t);
    const n = now instanceof Date ? now : new Date();
    const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    return d.getFullYear() === n.getFullYear() ? day : `${day} ${d.getFullYear()}`;
  }

  function folderOf(p) { return typeof p === 'string' ? p.split(/[\\/]/).filter(Boolean).pop() || p : ''; }

  /**
   * labelOf(wt, record, pr, now) -> { quoted, date, title, text }
   *   a typed name:   quoted = “name” exactly as typed (never renamed); title = PR title or task text
   *   a record only:  date = the creation date; title = PR title, else task text, else the branch
   *   no record:      title = PR title, else the branch, else the folder (as before S73)
   */
  function labelOf(wt, record, pr, now) {
    const branch = isDetached(wt) ? '' : wt.branch;
    const prTitle = pr && typeof pr.title === 'string' && pr.title.trim() ? pr.title : '';
    let quoted = null;
    let date = null;
    let title = '';
    if (record && typeof record.name === 'string' && record.name) {
      quoted = `\u201c${record.name}\u201d`;
      title = prTitle || record.taskText || '';
    } else if (record) {
      date = formatDate(record.createdAt, now);
      title = prTitle || record.taskText || branch || folderOf(wt.path);
    } else {
      title = prTitle || branch || folderOf(wt.path);
    }
    title = title ? shortTitle(title) : '';
    const lead = quoted || date;
    const text = lead && title ? `${lead}${quoted ? ' ' : ' · '}${title}` : (lead || title);
    return { quoted, date, title, text };
  }

  /**
   * buildModel(worktrees, { prs, panes, now }) -> { live, groups, liveCounts }
   *   worktrees  [{ path, branch, head?, record? }] (the primary checkout already removed)
   *   prs        main's cached PR list for the repo, or null when there is none
   *   panes      [{ worktree, cli, status, live }]
   */
  function buildModel(worktrees, ctx) {
    const c = ctx || {};
    const prs = Array.isArray(c.prs) ? c.prs : null;
    const prIndex = indexPrs(prs);
    const live = [];
    const groups = { automatic: [], other: { codex: [], claude: [] }, finished: [] };
    (Array.isArray(worktrees) ? worktrees : []).forEach((wt, order) => {
      if (!wt || typeof wt.path !== 'string') return;
      const record = wt.record && typeof wt.record === 'object' ? wt.record : null;
      const here = panesOn(wt, c.panes);
      const pr = titlePrOf(wt, prIndex);
      const item = {
        wt, record, order,
        provider: providerOf(wt, record, here),
        label: labelOf(wt, record, pr, c.now),
        prNumber: pr ? pr.number : null,
        status: null, reason: null, group: null, sub: null,
      };
      // A worktree with a live pane (not exited) always stays in the live list with its status, so a
      // pane waiting for Blue is never hidden in a closed group.
      if (!here.length) {
        const app = otherAppOf(wt.path);
        if (app) { item.group = GROUP.OTHER; item.sub = app; groups.other[app].push(item); return; }
        const merged = prs ? mergedPrOf(wt, prIndex, prs) : null;
        if (merged) { item.group = GROUP.FINISHED; item.prNumber = merged.number; groups.finished.push(item); return; }
        const auto = (record && record.automatic === true) ? 'record' : automaticPatternOf(wt.branch);
        if (auto) { item.group = GROUP.AUTOMATIC; item.reason = auto; groups.automatic.push(item); return; }
      }
      const paneNeeds = here.some((p) => NEEDS_PANE_STATES.has(p.status));
      const ready = openReadyPrOf(wt, prIndex);
      if (paneNeeds) { item.status = STATUS.NEEDS; item.reason = 'pane'; }
      else if (ready) { item.status = STATUS.NEEDS; item.reason = 'ready-for-review'; item.prNumber = ready.number; }
      else if (here.length) item.status = STATUS.WORKING;
      else item.status = STATUS.IDLE;
      live.push(item);
    });
    const createdAt = (it) => (it.record && Date.parse(it.record.createdAt)) || 0;
    live.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)
      || createdAt(b) - createdAt(a) || a.order - b.order);
    const liveCounts = { needs: 0, working: 0, idle: 0 };
    for (const it of live) liveCounts[it.status] += 1;
    return { live, groups, liveCounts };
  }

  function groupCount(model, id) {
    if (id === GROUP.OTHER) return model.groups.other.codex.length + model.groups.other.claude.length;
    return model.groups[id].length;
  }

  // The remembered open groups: only known ids, no repeats. Anything else is refused (null).
  function validOpenGroups(v) {
    return Array.isArray(v) && v.length <= GROUP_ORDER.length
      && v.every((g) => GROUP_ORDER.includes(g)) && new Set(v).size === v.length;
  }

  // The sidebar's "Open in VSCode" and "Open Terminal" need an open project. With none (a first
  // start with an empty projects folder, or one that is missing or can't be read) a click used to do
  // nothing and say nothing; this gives the plain reason and the way to add a project, for the
  // notice line. `listError` is what main's repo list answered ('missing', 'unreadable', 'failed'),
  // or '' when the folder was read and held no Git repository. null means: go ahead.
  const WORKSPACE_ACTION_LABEL = Object.freeze({ vscode: 'Open in VSCode', terminal: 'Open Terminal' });
  function workspaceActionRefusal(action, { repo, listError } = {}) {
    const label = WORKSPACE_ACTION_LABEL[action];
    if (!label) return 'That button is not known to Mako.';
    if (typeof repo === 'string' && repo) return null;
    const why = listError === 'unreadable' ? "Mako can't read your projects folder (see Logs)"
      : listError === 'missing' ? "your projects folder wasn't found"
        : listError === 'failed' ? "Mako couldn't list your projects (see Logs)"
          : 'there is no project open yet';
    // At most 240 characters: shell.showNotice cuts longer text (agent-list.test.js checks it).
    return `${label} needs a project, and ${why}. To add one, put its folder (a Git repository) in `
      + 'your projects folder, or pick another projects folder with 📁 at the top, then click ⟳.';
  }

  const api = {
    MAX_VISIBLE_LIVE, AUTOMATIC_PATTERNS, STATUS, STATUS_ORDER, STATUS_LABEL, GROUP, GROUP_ORDER,
    GROUP_LABEL, OTHER_SUB_LABEL, PROVIDER_LABEL, NEEDS_PANE_STATES,
    pathKey, otherAppOf, automaticPatternOf, providerOf, labelOf, formatDate, shortTitle, buildModel,
    groupCount, validOpenGroups, WORKSPACE_ACTION_LABEL, workspaceActionRefusal, mergedPrOf: (wt, prs) => mergedPrOf(wt, indexPrs(prs), prs),
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ccAgentList = api;
})(typeof window !== 'undefined' ? window : this);
