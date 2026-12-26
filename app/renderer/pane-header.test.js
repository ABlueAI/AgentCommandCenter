'use strict';
// Run: node app/renderer/pane-header.test.js
// S19: the pane header's branch and authority tags (a small DOM stub, no jsdom dependency).

const H = require('./pane-header');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const texts = (tags) => tags.map((t) => t.text);

process.stdout.write('\nwhat the header shows\n');
eq(texts(H.describeTags({ cli: 'claude', authority: 'medium', branch: 'agent/s19' })), ['agent/s19', 'Medium'], 'a Claude pane: branch, then authority');
eq(texts(H.describeTags({ cli: 'claude', authority: 'high' })), ['High'], 'no branch: authority only');
eq(texts(H.describeTags({ cli: 'claude', authority: 'minimum', readOnly: true, branch: 'b' })), ['b', 'read-only'], 'a read-only role says read-only, whatever the level');
eq(texts(H.describeTags({ cli: 'claude', authority: 'maximum' })), ['authority ?'], 'a level a pane never runs at is shown as unknown, never guessed');
eq(texts(H.describeTags({ cli: 'claude', authority: 'toString' })), ['authority ?'], 'an inherited property name is not a level');
eq(texts(H.describeTags({ cli: 'gemini', authority: 'medium', branch: 'b' })), ['b'], 'other CLIs carry no authority');
eq(texts(H.describeTags({ authority: 'medium' })), [], 'a shell with no branch shows nothing');
eq(texts(H.describeTags(null)), [], 'no options: nothing');
const long = H.describeTags({ branch: 'x'.repeat(100) })[0];
eq(long.text.length, H.MAX_BRANCH, 'a long branch name is cut');
assert(long.title.length > H.MAX_BRANCH, 'its full name is in the tooltip');
eq(H.describeTags({ branch: 'a\u001b[31mb' })[0].text, 'a [31mb', 'control characters become spaces');

process.stdout.write('\nmounting\n');
class Node {
  constructor(tag, cls) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.className = cls || ''; this._text = ''; this.parent = null; }
  set textContent(v) { this._text = String(v); }
  get textContent() { return this._text; }
  set innerHTML(_v) { throw new Error('innerHTML used'); }
  get nextSibling() { if (!this.parent) return null; const i = this.parent.children.indexOf(this); return this.parent.children[i + 1] || null; }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  insertBefore(c, ref) { c.parent = this; const i = ref ? this.children.indexOf(ref) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  querySelector(sel) { const cls = sel.slice(1); return this.children.find((c) => c.className.split(' ').includes(cls)) || null; }
}
const doc = { createElement: (tag) => new Node(tag) };
const head = new Node('div', 'term-head');
head.appendChild(new Node('span', 'dot'));
head.appendChild(new Node('span', 'name'));
head.appendChild(new Node('button', 'copy-out'));
eq(H.mountTags(doc, head, H.describeTags({ cli: 'claude', authority: 'medium', branch: '<img src=x>' })), 2, 'two tags mounted');
eq(head.children.map((c) => c.className), ['dot', 'name', 'pane-tag branch-tag', 'pane-tag auth-tag auth-medium', 'copy-out'], 'after the name, in order, before the buttons');
eq(head.children[2].textContent, '<img src=x>', 'a hostile branch name is text, never markup');
eq(H.mountTags(null, head, []), 0, 'nothing to mount into: nothing');
const bare = new Node('div', 'term-head');
eq(H.mountTags(doc, bare, H.describeTags({ branch: 'b' })), 1, 'a header with no name still gets the tag');

// #503: Claude Code forces default mode while the env scrub is on, so no tooltip may claim a mode,
// and a High launch says so once in the Logs tab.
process.stdout.write('\nthe scrub-forced default mode (#503)\n');
const titleOf = (authority) => H.describeTags({ cli: 'claude', authority })[0].title;
for (const level of ['minimum', 'medium', 'high']) {
  assert(!/^Started at \w+: (auto|plan) mode/.test(titleOf(level)), `${level}: the tooltip doesn't say the pane is in auto or plan mode`);
}
assert(/starts it in default mode.*then Mako presses Shift\+Tab to switch it to auto mode$/.test(titleOf('high')), 'the High tooltip says it starts in default mode and Mako switches it to auto (#510)');
assert(/edit tools are denied/.test(titleOf('minimum')), 'the Minimum tooltip names what holds: the edit tools are denied');
eq(H.launchNotice({ cli: 'claude', authority: 'high' }), H.HIGH_LAUNCH_NOTICE, 'a Claude pane at High gets the notice');
assert(/^\[authority\] High: [^\n]*default mode[^\n]*Mako presses Shift\+Tab[^\n]*auto mode[^\n]*says here whether that worked \(issues #503, #510\)\.\n$/.test(H.HIGH_LAUNCH_NOTICE), 'the notice is one Logs line naming default mode, the keystrokes Mako sends, that it reports the outcome, and the issues');
assert(!/three times/.test(H.HIGH_LAUNCH_NOTICE) && !/three times/.test(titleOf('high')), 'neither tells Blue to press the keys himself any more (#510)');
eq(H.launchNotice({ cli: 'claude', authority: 'high', readOnly: true }), null,
  'a read-only role at High (reviewer, codebase-scout) gets none: with only Read, Grep and Glob, the gain of auto mode (edits and commands without a prompt) does not apply, though a read outside its folder may still ask in default mode (#517), and main does not switch it (#510)');
eq(H.launchNotice({ cli: 'claude', authority: 'high', readOnly: false }), H.HIGH_LAUNCH_NOTICE, 'an explicit readOnly: false (Builder) still gets it');
eq(H.launchNotice({ cli: 'claude', authority: 'high', fenced: true }), null, 'a fenced role at High gets none: main sends it no mode');
eq(texts(H.describeTags({ cli: 'claude', authority: 'high', fenced: true, branch: 'b' })), ['b', 'fenced'], 'a fenced role shows "fenced", not a level');
assert(/no permission mode at any level/.test(H.describeTags({ cli: 'claude', authority: 'high', fenced: true })[0].title), 'its tooltip says why');
for (const authority of ['minimum', 'medium', 'maximum', undefined]) {
  eq(H.launchNotice({ cli: 'claude', authority }), null, `${authority}: no notice`);
}
for (const cli of ['codex', 'gemini', null]) {
  eq(H.launchNotice({ cli, authority: 'high' }), null, `${cli}: no notice for a pane with no Claude permission mode`);
}
eq(H.launchNotice(null), null, 'no options: no notice');

process.stdout.write('\nthe switch outcome on the High tag (#510)\n');
function stubHead(tagClasses) {
  const tag = {
    classes: new Set(tagClasses), attrs: {}, textContent: 'High',
    classList: { add(c) { tag.classes.add(c); } },
    setAttribute(k, v) { tag.attrs[k] = String(v); },
  };
  return {
    tag,
    querySelector(sel) {
      const want = { '.auth-tag.auth-high': 'auth-high' }[sel];
      if (!want) throw new Error(`unexpected selector ${sel}`);
      return tag.classes.has('auth-tag') && tag.classes.has(want) ? tag : null;
    },
  };
}
{
  const head = stubHead(['pane-tag', 'auth-tag', 'auth-high']);
  eq(H.markModeSwitch(head, { ok: true, presses: 3 }), true, 'a switched pane: the tag is updated');
  eq(head.tag.attrs.title, H.SWITCHED_TITLE, 'its tooltip says Mako switched it to auto mode, scrub on');
  eq(head.tag.textContent, 'High', 'its text stays "High"');
  assert(!head.tag.classes.has('auth-unconfirmed'), 'it is not marked unconfirmed');
}
{
  const head = stubHead(['pane-tag', 'auth-tag', 'auth-high']);
  eq(H.markModeSwitch(head, { ok: false, reason: "the pane didn't answer Shift+Tab within 5 s" }), true, 'a failed switch: the tag is updated');
  eq(head.tag.textContent, 'High ⚠', 'its text shows a warning on the pane');
  assert(head.tag.classes.has('auth-unconfirmed'), 'it gets the unconfirmed style');
  assert(head.tag.attrs.title.startsWith(H.NOT_SWITCHED_PREFIX) && /didn't answer Shift\+Tab within 5 s\. Press Shift\+Tab in the pane yourself\.$/.test(head.tag.attrs.title),
    'its tooltip gives the reason and what to do');
}
{
  const head = stubHead(['pane-tag', 'auth-tag', 'auth-high']);
  H.markModeSwitch(head, { ok: false, reason: 'a\u001b[31mb' });
  assert(!/\u001b/.test(head.tag.attrs.title), 'control characters in a reason never reach the tooltip');
}
{
  const head = stubHead(['pane-tag', 'auth-tag', 'auth-high']);
  H.markModeSwitch(head, null);
  assert(head.tag.classes.has('auth-unconfirmed') && /unknown reason/.test(head.tag.attrs.title), 'no result counts as a failure with an unknown reason, never as a success');
}
{
  const head = stubHead(['pane-tag', 'auth-tag', 'auth-medium']);
  eq(H.markModeSwitch(head, { ok: false, reason: 'x' }), false, 'a pane with no High tag is left alone');
  eq(head.tag.textContent, 'High', 'nothing changed on it');
}
{
  const head = stubHead(['pane-tag', 'auth-tag', 'auth-readonly']);
  head.tag.textContent = 'read-only';
  eq(H.markModeSwitch(head, { ok: false, reason: 'the pane closed' }), false, 'a read-only tag is never looked for: main never switches a read-only role (#517)');
  eq(head.tag.textContent, 'read-only', 'its tag is left as it is');
}
eq(H.markModeSwitch(null, { ok: true }), false, 'no header: nothing to mark');
eq(H.markModeSwitch({}, { ok: true }), false, 'a header without querySelector: nothing to mark');

process.stdout.write('\nwhich project and branch a pane works in (the brain tab, worker F item 6)\n');
{
  const worktrees = [
    { path: 'C:/Projects/mako-wt/fix-logs', branch: 'claude/fix-logs' },
    { path: 'C:/Projects/mako-wt/detached', branch: '(detached)' },
    { path: 'C:/Projects/mako-wt/nobranch' },
  ];
  const base = { repoPath: 'C:\\Projects\\Mako', repoLabel: 'Mako', worktrees, primaryBranch: 'main', listed: true };
  const yes = (repo, branch) => ({ repo, branch, known: true, other: false });
  const other = { repo: '', branch: '', known: true, other: true };
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/mako-wt/fix-logs' }), yes('Mako', 'claude/fix-logs'),
    'a worktree of the selected repo: its repo and the worktree list\'s branch, not the folder name');
  eq(H.paneProject({ ...base, worktree: 'c:\\projects\\MAKO-WT\\fix-logs\\' }), yes('Mako', 'claude/fix-logs'),
    'backslashes, a trailing slash and another case still name the same Windows folder');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/mako-wt/detached' }).branch, '(detached)', 'a detached worktree says so, as the list does');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/mako-wt/nobranch' }), yes('Mako', ''), 'no branch in the list: no branch, never a guess');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/Mako' }), yes('Mako', 'main'),
    'the primary checkout (the New terminal button\'s shell) belongs to the repo, with the primary\'s branch from the list');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/Mako', primaryBranch: undefined }), yes('Mako', ''), 'no primary branch known: none shown');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/other-wt/x' }), other,
    'a folder that is not one of the selected repo\'s: "Another repo", never the picker\'s name nor "No repo" (item 3i (4))');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/Mako-old' }), other, 'a sibling whose name starts with the repo\'s is not the repo');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/mako-wt/fix-logs-2' }), other, 'a sibling whose name starts with a worktree\'s is not that worktree');
  eq(H.paneProject({ ...base, worktree: null }), yes('', ''), 'a pane with no folder (the Dockview layout\'s new pane): "No repo"');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/mako-wt/fix-logs', repoLabel: '' }), { repo: '', branch: '', known: false, other: false },
    'a repo selected while the picker has no name for it yet: unknown, never "Another repo" (review run 1 on #1056)');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/Mako', repoPath: '' }), other, 'no repo path: "Another repo"');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/mako-wt/fix-logs', worktrees: [null, { path: 7 }] }), other, 'bad list entries are skipped');
  eq(H.paneProject(), yes('', ''), 'no options: "No repo"');
  // The list not read yet (loading, or its read failed) is not the same as "not in the list".
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/mako-wt/fix-logs', listed: false }), { repo: '', branch: '', known: false, other: false },
    'while the worktree list is unread, a pane with a folder is not known: never "No repo"');
  eq(H.paneProject({ ...base, worktree: 'C:/Projects/Mako', listed: undefined }).known, false, 'nor is the primary checkout');
  eq(H.paneProject({ ...base, worktree: null, listed: false }).known, true, 'a pane with no folder is "No repo" whatever the list');

  // Wiring: app.js gives the brain tab paneProject's answer, asked again until it is found.
  const src = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const i = src.indexOf('paneData.brain = {');
  assert(i !== -1, 'app.js builds the brain tab\'s pane record');
  const line = src.slice(i, src.indexOf('\n', i));
  assert(/repo: '', branch: '', projectFixed: false/.test(line), 'which starts with no project, not the picker\'s label');
  const r = src.indexOf('function brainResolveProject(t)');
  assert(r !== -1, 'brainResolveProject exists');
  const body = src.slice(r, src.indexOf('\n}\n', r));
  assert(/if \(t\.brain\.projectFixed && \(!listed \|\| t\.brain\.repoPath !== state\.repo\)\) return;/.test(body), 'a found project stays, read again only from a new list of its own repo');
  assert(/t\.brain\.projectFixed = true; t\.brain\.repoPath = state\.repo; return;/.test(body), 'which repo it was found in is kept');
  assert(/\/\/ A found pane whose folder has left the list[^\n]*\n\s*if \(t\.brain\.projectFixed\) return;/.test(body), 'a found pane not in the new list keeps what it had');
  assert(/p\.other \? BRAIN_REPO_OTHER : p\.known \? '' : BRAIN_REPO_UNKNOWN/.test(body) && /const BRAIN_REPO_OTHER = 'Another repo';/.test(src), 'a folder of another repo says "Another repo" (item 3i (4))');
  assert(/ccPaneHeader\.paneProject\(\{ worktree: t\.worktree, repoPath: state\.repo/.test(body), 'it asks paneProject with the pane\'s own folder');
  assert(/const listed = !!state\.repo && worktreesListedFor === state\.repo;/.test(body) && /primaryBranch: state\.primaryBranch, listed \}/.test(body), 'and whether the list was read for the selected repo');
  assert(/p\.known \? '' : BRAIN_REPO_UNKNOWN/.test(body), 'an unread list says "Repo unknown", not "No repo"');
  const bi = src.indexOf('function brainInput(id)');
  assert(bi !== -1 && /brainResolveProject\(t\);/.test(src.slice(bi, bi + 200)), 'every brain read asks again until found');
  assert(/state\.worktrees = all\.slice\(1\);\n\s*state\.primaryBranch = [^\n]+\n(?:\s*\/\/[^\n]*\n)*\s*worktreesListedFor = all\.length > 0 \? repo : '';/.test(src),
    'only a successful list read marks the list as read, and an empty answer (main\'s answer when Git fails) does not');
  assert((src.match(/worktreesListedFor = repo;/g) || []).length === 0, 'nothing else marks the list as read');

  // Item 3i (4), run for real: app.js's brainResolveProject with made-up state and the real paneProject.
  const start = src.indexOf('const BRAIN_REPO_UNKNOWN');
  const fn = src.slice(start, src.indexOf('\n}\n', r) + 2);
  const make = new Function('window', 'state', 'aquariumRepoLabel', 'getListed', `let worktreesListedFor; ${fn}
    return (t) => { worktreesListedFor = getListed(); brainResolveProject(t); return t.brain; };`);
  const st = { repo: 'C:\\Projects\\Mako', worktrees: [{ path: 'C:/Projects/mako-wt/a', branch: 'claude/a' }], primaryBranch: 'main' };
  let listedFor = st.repo;
  let label = 'Mako';
  const resolve = make({ ccPaneHeader: H }, st, () => label, () => listedFor);
  const pane = (worktree) => ({ worktree, brain: { repo: '', branch: '', projectFixed: false } });
  const a = pane('C:/Projects/mako-wt/a');
  eq([resolve(a).repo, a.brain.branch], ['Mako', 'claude/a'], 'a pane in the selected repo is named, with its branch');
  st.worktrees = [{ path: 'C:/Projects/mako-wt/a', branch: 'claude/a-2' }];
  eq(resolve(a).branch, 'claude/a-2', 'a new worktree list with another branch in its folder shows that branch (item 3i (4))');
  st.worktrees = [];
  eq([resolve(a).repo, a.brain.branch], ['Mako', 'claude/a-2'], 'a list that no longer has its folder keeps what it had');
  listedFor = '';
  st.worktrees = [{ path: 'C:/Projects/mako-wt/a', branch: 'claude/other' }];
  eq(resolve(a).branch, 'claude/a-2', 'an unread list changes nothing');
  const b = pane('D:/Elsewhere/other-wt/x');
  listedFor = st.repo;
  eq(resolve(b).repo, 'Another repo', 'a resumed pane of a repo the picker doesn\'t show says "Another repo", not "No repo"');
  eq(b.brain.projectFixed, false, 'and is asked again, so it is named once its repo is picked');
  const otherRepo = 'D:\\Elsewhere\\other';
  st.repo = otherRepo; listedFor = otherRepo; label = 'other';
  st.worktrees = [{ path: 'D:/Elsewhere/other-wt/x', branch: 'feature/x' }];
  eq([resolve(b).repo, b.brain.branch], ['other', 'feature/x'], 'picking its repo names it');
  eq([resolve(a).repo, a.brain.branch], ['Mako', 'claude/a-2'], 'and a pane found in the first repo keeps its name and branch while another repo is picked');
  const c = pane(null);
  eq(resolve(c).repo, '', 'a pane with no folder is still "No repo"');
  const d = pane('C:/Projects/mako-wt/a');
  listedFor = '';
  eq(resolve(d).repo, 'Repo unknown (agent list not read; see Logs)', 'an unread list still says "Repo unknown"');
  assert(/state\.worktrees = \[\];\n\s*state\.primaryBranch = '';\n\s*worktreesListedFor = '';/.test(src), 'and a repo change clears it');
}

process.stdout.write(`\npane-header: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
