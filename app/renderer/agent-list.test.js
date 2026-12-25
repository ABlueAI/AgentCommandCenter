'use strict';
// Run: node app/renderer/agent-list.test.js
// S73: grouping, precedence, the 8-row cap, naming and the provider badge of the agent list.

const fs = require('fs');
const path = require('path');
const L = require('./agent-list');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const sha = (c) => c.repeat(40);
const now = new Date('2026-12-03T12:00:00Z');
const wt = (p, branch, head, record) => Object.assign({ path: p, branch }, head ? { head } : {}, record ? { record } : {});
const pr = (number, headRefName, headRefOid, state, isDraft = false, title = `PR ${number}`) => ({ number, title, state, isDraft, headRefName, headRefOid });

process.stdout.write('\nthe cap\n');
assert(L.MAX_VISIBLE_LIVE === 8, 'at most 8 live rows show (Blue, 2026-12-03)');
{
  const css = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert(/\.agent-live \{[^}]*max-height: calc\(var\(--agent-live-max, 8\)/.test(css), 'the sidebar live area height derives from --agent-live-max');
  assert(/\.agent-grid \{[^}]*max-height: calc\(var\(--agent-live-max, 8\)/.test(css), 'the grid height derives from --agent-live-max');
  assert((app.match(/'--agent-live-max', String\(window\.ccAgentList\.MAX_VISIBLE_LIVE\)\)/g) || []).length === 2, 'app.js sets --agent-live-max from the one constant on both the list and the grid');
}

process.stdout.write('\ngroups and precedence\n');
{
  const trees = [
    wt('D:/W/repo-a', 'agent/a', sha('a')),                                // idle
    wt('D:/W/repo-b', 'agent/b', sha('b')),                                // working (pane)
    wt('D:/W/repo-c', 'agent/c', sha('c')),                                // needs (pane waiting)
    wt('D:/W/repo-d', 'claude/s12-x', sha('d')),                           // needs (open ready PR)
    wt('D:/W/repo-e', 'claude/s13-y', sha('e')),                           // draft PR: idle
    wt('D:/W/repo-f', 'claude/s14-z', sha('f')),                           // finished (merged, same head)
    wt('D:/W/repo-g', 'claude/s15-w', sha('9')),                           // merged PR but new commits: live
    wt('D:/W/repo-h', 'claude/sweeper-status-2026-12-01', sha('1')),       // automatic
    wt('D:/W/repo-i', 'claude/runner-status-2026-12-02', sha('2')),        // automatic
    wt('D:/W/repo-j', 'dependabot/npm_and_yarn/x', sha('3')),              // automatic
    wt('C:\\Users\\sampleuser\\.codex\\worktrees\\ab12\\repo', 'codex/x', sha('4')), // other: codex
    wt('D:/W/repo/.claude/worktrees/agent-1', 'claude/sweeper-q', sha('5')), // other beats automatic
    wt('D:/W/repo/.CLAUDE/Worktrees/agent-2', 'claude/s16', sha('f')),     // other beats finished (any case)
    wt('D:/W/repo-k', 'agent/k', sha('6'), { id: 'kaaaaaaa', name: null, taskText: null, provider: 'claude', createdAt: '2026-12-01T00:00:00Z', automatic: true }),
    wt('D:/W/repo-l', '(detached)', sha('7')),                             // detached, merged head
    wt('D:/W/repo-m', 'agent/m', sha('0')),                                // brand-new branch at main: never finished
  ];
  const prs = [
    pr(12, 'claude/s12-x', sha('d'), 'OPEN'),
    pr(13, 'claude/s13-y', sha('e'), 'OPEN', true),
    pr(14, 'claude/s14-z', sha('f'), 'MERGED'),
    pr(15, 'claude/s15-w', sha('8'), 'MERGED'),
    pr(16, 'claude/s16', sha('f'), 'MERGED'),
    pr(17, 'other/x', sha('7'), 'MERGED'),
    pr(18, 'main', sha('0'), 'CLOSED'),
  ];
  const panes = [
    { worktree: 'D:\\W\\repo-b', cli: 'claude', status: 'working', live: true },
    { worktree: 'd:/w/REPO-C/', cli: 'claude', status: 'attention', live: true },
    { worktree: 'D:/W/repo-a', cli: 'codex', status: '', live: false },   // exited: not live
  ];
  const m = L.buildModel(trees, { prs, panes, now });
  const ids = (items) => items.map((it) => it.wt.path.split(/[\\/]/).pop());
  assert(JSON.stringify(ids(m.live).sort()) === JSON.stringify(['repo-a', 'repo-b', 'repo-c', 'repo-d', 'repo-e', 'repo-g', 'repo-m']), `exactly the live worktrees are live (got ${ids(m.live).join()})`);
  assert(m.live[0].status === 'needs' && m.live[1].status === 'needs', '"Needs you" first');
  assert(m.live.find((i) => i.wt.path.endsWith('repo-c')).reason === 'pane', 'a pane waiting for input needs you (path matched without case or slash)');
  assert(m.live.find((i) => i.wt.path.endsWith('repo-d')).reason === 'ready-for-review', 'an open, non-draft PR needs you (ready for review)');
  assert(m.live.find((i) => i.wt.path.endsWith('repo-b')).status === 'working', 'a live pane that does not need you is working');
  assert(m.live.find((i) => i.wt.path.endsWith('repo-a')).status === 'idle', 'an exited pane does not count as working');
  assert(m.live.find((i) => i.wt.path.endsWith('repo-e')).status === 'idle', 'a draft PR is not ready for review');
  assert(m.live.map((i) => i.status).join() === [...m.live.map((i) => i.status)].sort((a, b) => L.STATUS_ORDER.indexOf(a) - L.STATUS_ORDER.indexOf(b)).join(), 'live rows are ordered needs, working, idle');
  assert(ids(m.groups.finished).join() === 'repo-f,repo-l', 'finished: a merged PR whose head is exactly HEAD (and a detached HEAD at a merged head)');
  assert(m.live.some((i) => i.wt.path.endsWith('repo-g')), 'a branch with new commits after its PR merged stays live');
  assert(m.live.some((i) => i.wt.path.endsWith('repo-m')), 'a brand-new branch with no commits is never finished');
  assert(ids(m.groups.automatic).join() === 'repo-h,repo-i,repo-j,repo-k', 'automatic: sweeper, runner and Dependabot branches, and a record marked automatic');
  assert(ids(m.groups.other.codex).join() === 'repo', 'other apps: a .codex\\worktrees path is Codex');
  assert(ids(m.groups.other.claude).join() === 'agent-1,agent-2', 'other apps beat automatic and finished; .claude/worktrees matched in any case');
  assert(L.groupCount(m, 'other') === 3 && L.groupCount(m, 'automatic') === 4 && L.groupCount(m, 'finished') === 2, 'group counts');
  const noPr = L.buildModel(trees, { prs: null, panes, now });
  assert(noPr.groups.finished.length === 0 && !noPr.live.some((i) => i.reason === 'ready-for-review'), 'without PR data nothing is finished or ready for review');
  assert(!L.otherAppOf('D:/W/my.codex/worktrees-x') && L.otherAppOf('/home/sampleuser/.codex/worktrees') === 'codex', 'the other-app rule matches whole path segments only');
}

process.stdout.write('\npane statuses, and a live pane beats every group\n');
{
  const trees = [
    wt('D:/W/r-ended', 'agent/e', sha('a')),
    wt('D:/W/r-failed', 'agent/f', sha('b')),
    wt('D:/W/r-auto', 'claude/sweeper-status-2026-12-03', sha('c')),
    wt('D:/W/r-done', 'claude/s20-done', sha('d')),
    wt('D:/W/repo/.codex/worktrees/x1/repo', 'codex/y', sha('e')),
    wt('D:/W/r-auto-exited', 'claude/runner-status-2026-12-03', sha('1')),
  ];
  const prs = [pr(20, 'claude/s20-done', sha('d'), 'MERGED')];
  const panes = [
    { worktree: 'D:/W/r-ended', cli: 'claude', status: 'turn ended', live: true },
    { worktree: 'D:/W/r-failed', cli: 'claude', status: 'failed', live: true },
    { worktree: 'D:/W/r-auto', cli: 'claude', status: 'attention', live: true },
    { worktree: 'D:/W/r-done', cli: 'claude', status: 'working', live: true },
    { worktree: 'D:/W/repo/.codex/worktrees/x1/repo', cli: 'codex', status: '', live: true },
    { worktree: 'D:/W/r-auto-exited', cli: 'claude', status: 'attention', live: false },
  ];
  const m = L.buildModel(trees, { prs, panes, now });
  const st = (end) => { const it = m.live.find((i) => i.wt.path.endsWith(end)); return it ? it.status : null; };
  assert(st('r-ended') === 'needs', 'a pane whose turn ended needs you');
  assert(st('r-failed') === 'needs', 'a failed pane needs you');
  assert(st('r-auto') === 'needs' && m.groups.automatic.every((i) => !i.wt.path.endsWith('r-auto')), 'an automatic worktree with a pane waiting stays live, under "Needs you", not in the closed group');
  assert(st('r-done') === 'working' && m.groups.finished.length === 0, 'a finished worktree with a live pane stays live as working');
  assert(st('x1/repo') === 'working' && L.groupCount(m, 'other') === 0, 'another app\'s worktree with a live pane stays live');
  assert(m.groups.automatic.length === 1 && m.groups.automatic[0].wt.path.endsWith('r-auto-exited'), 'an exited pane does not hold a worktree in the live list');
}

process.stdout.write('\nthe automatic pattern table\n');
{
  const yes = ['claude/sweeper-status-2026-12-01', 'Codex/Sweeper-fix', 'claude/runner-status-2026-12-02', 'claude/routine-nightly', 'dependabot/npm_and_yarn/electron-40'];
  const no = ['claude/s73-agent-list', 'agent/abcdefgh', 'claude/keen-gates-08zbwy', 'feature/sweeper-ui', 'claude/my-runner-tool', 'main', undefined];
  assert(yes.every((b) => L.automaticPatternOf(b)), 'matches sweeper, runner, routine and Dependabot branches, any case');
  assert(no.every((b) => !L.automaticPatternOf(b)), 'matches nothing else (builder sessions, agents, other branches)');
}

process.stdout.write('\nnaming\n');
{
  const rec = (over) => Object.assign({ id: 'abcdefgh', name: null, taskText: null, provider: 'claude', createdAt: '2026-11-28T09:00:00Z', automatic: false }, over);
  const t = (w, r, p) => L.labelOf(w, r, p, now);
  const named = t(wt('/x/abcdefgh', 'agent/abcdefgh'), rec({ name: '  "Odd" <b>name</b>' }), null);
  assert(named.quoted === '\u201c  "Odd" <b>name</b>\u201d' && named.date === null, 'a typed name shows first in quotation marks, exactly as typed, with no date');
  const namedPr = t(wt('/x/abcdefgh', 'agent/abcdefgh'), rec({ name: 'Search', taskText: 'task words' }), pr(5, 'agent/abcdefgh', sha('a'), 'OPEN', false, 'S99: Add search'));
  assert(namedPr.text === '\u201cSearch\u201d S99: Add search', 'a named agent is followed by its PR title');
  const dated = t(wt('/x/abcdefgh', 'agent/abcdefgh'), rec({ taskText: 'Fix the login page' }), null);
  assert(dated.date === '28 Nov' && dated.title === 'Fix the login page' && dated.text === '28 Nov · Fix the login page', 'no name: the date, then the task text');
  const datedPr = t(wt('/x/abcdefgh', 'agent/abcdefgh'), rec({ taskText: 'Fix' }), pr(6, 'agent/abcdefgh', sha('a'), 'MERGED', false, 'Fix login'));
  assert(datedPr.text === '28 Nov · Fix login', 'the PR title wins over the task text');
  assert(t(wt('/x/abcdefgh', 'agent/abcdefgh'), rec({}), null).text === '28 Nov · agent/abcdefgh', 'no name, PR or task text: the date and the branch');
  assert(L.labelOf(wt('/x/y', 'agent/y'), rec({ createdAt: '2025-03-01T09:00:00Z' }), null, now).date === '1 Mar 2025', 'another year shows the year');
  assert(t(wt('/x/foreign', 'feature/z'), null, null).text === 'feature/z', 'no record: the branch, as before');
  assert(t(wt('/x/foreign', 'feature/z'), null, pr(7, 'feature/z', sha('a'), 'OPEN', false, 'Title')).text === 'Title', 'no record: the PR title when known');
  assert(t(wt('/x/foreign-folder', '(detached)'), null, null).text === 'foreign-folder', 'detached with no record: the folder');
  assert(t(wt('/x/foreign', 'feature/z'), null, Object.assign(pr(9, 'feature/z', sha('a'), 'OPEN'), { title: null })).text === 'feature/z',
    'a PR whose title main withheld (control or direction characters) falls back to the branch');
  const long = t(wt('/x/y', 'b'), null, pr(8, 'b', sha('a'), 'OPEN', false, 'x'.repeat(100)));
  assert(long.title.length === 60 && long.title.endsWith('…'), 'long titles are shortened to 60 characters');
}

process.stdout.write('\nprovider badge\n');
{
  const p = (w, r, panes) => L.providerOf(w, r, panes);
  assert(p(wt('/x/a', 'codex/a'), { provider: 'claude' }) === 'claude', 'the stored record wins over the branch');
  assert(p(wt('/x/a', 'claude/a'), { provider: 'gemini' }) === null, 'a Gemini record gives no Claude or Codex badge');
  assert(p(wt('/u/.codex/worktrees/a', 'claude/a'), null) === 'codex', 'the other-app path wins over the branch');
  assert(p(wt('/x/a', 'Codex/a'), null) === 'codex' && p(wt('/x/a', 'claude/a'), null) === 'claude', 'branch prefix');
  assert(p(wt('/x/a', 'agent/a'), null, [{ cli: 'codex' }]) === 'codex', 'the CLI of a live pane on it');
  assert(p(wt('/x/a', 'agent/a'), null, [{ cli: 'codex' }, { cli: 'claude' }]) === null, 'mixed panes: no badge, never a guess');
  assert(p(wt('/x/a', 'agent/a'), null, []) === null, 'nothing known: no badge');
}

process.stdout.write('\nremembered groups\n');
{
  assert(L.validOpenGroups([]) && L.validOpenGroups(['automatic', 'finished']), 'known groups are accepted');
  assert(!L.validOpenGroups(['automatic', 'automatic']) && !L.validOpenGroups(['live']) && !L.validOpenGroups('automatic'), 'repeats, unknown ids and non-lists are refused');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const m = /const AGENT_LIST_GROUPS = (\[[^\]]*\]);/.exec(main);
  assert(m && JSON.stringify(JSON.parse(m[1].replace(/'/g, '"'))) === JSON.stringify(L.GROUP_ORDER), "main's settings check knows exactly the renderer's groups");
}

process.stdout.write('\nOpen Terminal and Open in VSCode with no project (worker F item 5)\n');
{
  const R = L.workspaceActionRefusal;
  assert(R('terminal', { repo: 'C:\\Projects\\mako', listError: '' }) === null, 'a project open: the button goes ahead');
  assert(R('vscode', { repo: '/home/b/mako' }) === null, 'a project open: Open in VSCode goes ahead');
  const none = R('terminal', { repo: '', listError: '' });
  assert(/^Open Terminal needs a project, and there is no project open yet\./.test(none), 'no project: Open Terminal says why, by its name');
  assert(/put its folder \(a Git repository\) in your projects folder/.test(none) && /📁/.test(none) && /⟳/.test(none), 'no project: it says how to add one (folder inside, or 📁, then ⟳)');
  assert(/^Open in VSCode needs a project/.test(R('vscode', {})), 'no arguments count as no project');
  assert(/wasn't found/.test(R('terminal', { repo: '', listError: 'missing' })), "a missing projects folder is named as missing");
  assert(/can't read your projects folder \(see Logs\)/.test(R('terminal', { repo: '', listError: 'unreadable' })), 'an unreadable projects folder is named, with Logs');
  assert(/couldn't list your projects/.test(R('vscode', { repo: '', listError: 'failed' })), 'a failed list is named');
  assert(R('terminal', { repo: 42 }) !== null, 'a repo that is not a path string is not a project');
  {
    const lens = [];
    for (const a of ['vscode', 'terminal']) for (const e of ['', 'missing', 'unreadable', 'failed']) lens.push(R(a, { repo: '', listError: e }).length);
    assert(Math.max(...lens) <= 240, `every notice fits the notice line's 240 characters (longest ${Math.max(...lens)})`);
  }
  assert(R('github', { repo: '/x' }) === 'That button is not known to Mako.', 'an unknown button is refused, not opened');
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert(/\$\('#openTerminal'\)\.onclick = workspaceAction\('terminal', \(repo\) => cc\.openTerminal\(repo\)\);/.test(app), 'app.js: Open Terminal goes through the refusal check');
  assert(/\$\('#openVscode'\)\.onclick = workspaceAction\('vscode', \(repo\) => cc\.openVscode\(repo\)\);/.test(app), 'app.js: Open in VSCode goes through the refusal check');
  assert(/const refusal = window\.ccAgentList\.workspaceActionRefusal\(action, \{ repo: state\.repo, listError: state\.reposError \}\);\s*if \(refusal\) \{ appendLog\(`\[workspace\] \$\{refusal\}\\n`\); if \(shell\) shell\.showNotice\(refusal, 10000\); return; \}/.test(app), 'app.js: a refusal goes to the notice line and Logs, and opens nothing');
  assert(!/state\.repo && cc\.open(Terminal|Vscode)\(state\.repo\)/.test(app), 'app.js: no silent "state.repo &&" path is left');
  assert(/catch \(e\) \{ state\.reposError = 'failed';/.test(app) && /if \(!Array\.isArray\(response\?\.repos\)\) \{ state\.reposError = 'failed';/.test(app) && /state\.reposError = typeof response\.error === 'string' \? response\.error : '';/.test(app), "app.js: the list's failure reason is kept for the notice");
}

process.stdout.write(`\nagent-list: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
