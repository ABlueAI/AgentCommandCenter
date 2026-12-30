'use strict';
// Run: node app/composer/vault-knows.test.js
// S82: "What Mako knows" (V9) against a fixture vault on disk: today's brief, recent decisions
// (the vault's rollup and the repo log), recent session notes, "What Mako is unsure of", plain-text
// search that finds a planted note, links only to files it served, and the failure path from
// docs/PLAN-1.1.md "S51 details": a vault folder that is missing or unreadable is named with its
// path and reason, never an empty panel. Guards: no symlink followed, dot folders skipped, caps hold.

const fs = require('fs');
const os = require('os');
const path = require('path');
const V = require('./vault-knows');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-vault-knows-'));
const VAULT = path.join(TMP, 'Mako-Vault');
const OUTSIDE = path.join(TMP, 'outside');
const REPO_DECISIONS = path.join(TMP, 'DECISIONS.md');
const NOW = new Date(2026, 11, 9, 9, 30); // local 2026-12-09 09:30
const TODAY = '2026-12-09';

function put(rel, text) {
  const f = path.join(VAULT, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
}
const note = (fm, body) => `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${body}\n`;

put('Mako index.md', '# Mako index\n');
put(`Mako/Briefs/${TODAY}.md`, '# Morning brief\n\n- Two PRs merged overnight\n- S82 waits on Blue\n');
put('Mako/Briefs/2026-12-08.md', '# Yesterday\n');
put('Mako/Projects/AgentCommandCenter/Decisions.md', [
  '# Decisions', '',
  '- 2026-12-07 · Vault syncs through Git · [[Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-07 AgentCommandCenter-411 S48 Vault memory|S48 Vault memory]]',
  '- ~~2026-12-05 · Old choice~~ (replaced by [[x|y]]) · [[Mako/Projects/AgentCommandCenter/Tasks/2026-12/z|z]]',
  '- 2026-12-02 · Keep the sweeper hourly',
  'not a decision line',
].join('\n'));
put('Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-07 AgentCommandCenter-411 S48 Vault memory.md', note({ 'mako-task': 'acc-411', date: '2026-12-07', title: 'S48 Vault memory', status: 'merged' }, '# S48\n\n## Outcome\nDone.\n\n## Unsure\n\n- Whether H1 keeps its deploy key\n- Second unsure line\n'));
put('Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-08 AgentCommandCenter-499 S78 Receipts.md', note({ 'mako-task': 'acc-499', date: '2026-12-08', title: 'S78 Receipts\u0007 and ask', status: 'open' }, '# S78\n\nThe Stop hook timing is not verified on Windows.\n'));
put('Mako/Projects/AgentCommandCenter/Tasks/2026-11/2026-11-30 AgentCommandCenter-300 Old.md', note({ date: '2026-11-30', title: 'Old task' }, 'Body.\n'));
put('Mako/Topics/video-captions.md', note({ 'mako-topic': 'video-captions', name: 'Video captions', state: 'working' }, '## Unsure\n\n- Which caption format Blue wants\n'));
put('Notes/Planted.md', '# A planted note\n\nThe heron-marmalade protocol lives here.\n');
put('.obsidian/workspace.md', 'heron-marmalade in a dot folder\n');
fs.mkdirSync(OUTSIDE, { recursive: true });
fs.writeFileSync(path.join(OUTSIDE, 'secret.md'), 'heron-marmalade outside the vault\n');
let symlinkOk = true;
try { fs.symlinkSync(OUTSIDE, path.join(VAULT, 'Linked'), 'junction'); } catch { symlinkOk = false; }
fs.writeFileSync(REPO_DECISIONS, '# Decisions log\n\n## 2026-12-08: self-running lanes (D-116)\n\ntext\n\n## 2026-12-06: Composer v1 scope signed (D-104)\n');

function make(over) {
  const o = over || {};
  return V.createVaultKnows({
    fs: o.fs || fs,
    now: o.now || (() => NOW),
    getVaultDir: o.getVaultDir || (() => VAULT),
    getRepoDecisionsFile: o.getRepoDecisionsFile || (() => REPO_DECISIONS),
    isWin: o.isWin || false,
    limits: o.limits,
  });
}

process.stdout.write('vault-knows: failure paths name the vault and the reason\n');
{
  const notSet = make({ getVaultDir: () => '' }).overview();
  eq([notSet.ok, notSet.reason], [false, V.REASON.NOT_SET], 'no vault folder chosen: vault-not-set');
  const missing = make({ getVaultDir: () => path.join(TMP, 'nope') }).overview();
  eq([missing.ok, missing.reason, missing.detail], [false, V.REASON.NOT_READABLE, 'ENOENT'], 'a missing folder: vault-not-readable, ENOENT');
  assert(missing.path.endsWith('nope'), 'the refusal carries the path Blue chose');
  const file = make({ getVaultDir: () => REPO_DECISIONS }).overview();
  eq([file.reason, file.detail], [V.REASON.NOT_READABLE, 'not a folder'], 'a file, not a folder');
  const unc = make({ getVaultDir: () => '\\\\host\\share\\vault', isWin: true }).overview();
  eq(unc.reason, V.REASON.NETWORK, 'a network share is refused before any read');
  const rel = make({ getVaultDir: () => 'relative/vault' }).overview();
  eq(rel.reason, V.REASON.NOT_ABSOLUTE, 'a relative path is refused');
  const throwing = make({ getVaultDir: () => { throw new Error('settings.json unreadable'); } }).overview();
  eq(throwing.reason, V.REASON.NOT_READABLE, 'a settings read that throws is named, not shown as empty');
  const denyFs = Object.assign(Object.create(fs), { readdirSync: (p, o) => { if (p === fs.realpathSync(VAULT)) { const e = new Error('denied'); e.code = 'EACCES'; throw e; } return fs.readdirSync(p, o); } });
  const denied = make({ fs: denyFs }).overview();
  eq([denied.ok, denied.reason, denied.detail], [false, V.REASON.NOT_READABLE, 'EACCES'], 'an unreadable folder: vault-not-readable, EACCES');
  const s = make({ getVaultDir: () => path.join(TMP, 'nope') }).search('heron');
  eq(s.reason, V.REASON.NOT_READABLE, 'search gives the same refusal, never an empty result');
}

process.stdout.write('vault-knows: the panel lists and links real files from the fixture vault\n');
const k = make();
const ov = k.overview();
{
  assert(ov.ok === true, 'overview reads the vault');
  eq([ov.brief.state, ov.brief.date], ['ok', TODAY], "today's brief is today's file");
  eq(ov.brief.lines, ['Morning brief', 'Two PRs merged overnight', 'S82 waits on Blue'], 'brief lines, heading marks and bullets stripped');
  eq([ov.brief.heads, ov.brief.more], [[0], 0], 'the heading is marked, nothing cut');
  eq(ov.brief.link, `Mako/Briefs/${TODAY}.md`, 'the brief links its file');
  eq(ov.decisions.map((x) => [x.date, x.text, x.source]), [
    ['2026-12-08', 'self-running lanes (D-116)', 'repo'],
    ['2026-12-07', 'Vault syncs through Git', 'vault'],
    ['2026-12-06', 'Composer v1 scope signed (D-104)', 'repo'],
    ['2026-12-02', 'Keep the sweeper hourly', 'vault'],
  ], 'decisions from both logs, newest first, struck lines left out');
  eq(ov.decisions[1].link, 'Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-07 AgentCommandCenter-411 S48 Vault memory.md', 'a vault decision links its task note');
  eq(ov.decisions[3].link, 'Mako/Projects/AgentCommandCenter/Decisions.md', 'one with no note links the rollup');
  eq(ov.decisions[0].link, 'repo:docs/DECISIONS.md', 'a repo decision links docs/DECISIONS.md');
  eq(ov.sessions.map((x) => x.title), ['S78 Receipts and ask', 'S48 Vault memory', 'Old task'], 'session notes newest first, control characters removed');
  eq(ov.sessions[1].status, 'merged', 'status from front matter');
  eq(ov.sessions[0].link, 'Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-08 AgentCommandCenter-499 S78 Receipts.md', 'each note links its file');
  eq(ov.unsure.map((x) => x.text), [
    'The Stop hook timing is not verified on Windows.',
    'Whether H1 keeps its deploy key',
    'Second unsure line',
    'Which caption format Blue wants',
  ], '"What Mako is unsure of": Unsure bullets and "not verified" lines, topics included');
  eq(ov.unsure[3].link, 'Mako/Topics/video-captions.md', 'an unsure line links its note');
  eq(ov.problems, [], 'no problems in a good vault');
}

process.stdout.write('vault-knows: no brief yet, and a file that fails is named\n');
{
  const later = make({ now: () => new Date(2026, 11, 10, 8, 0) }).overview();
  eq([later.brief.state, later.brief.date], ['none', '2026-12-10'], 'no brief file today: "none", not an error');
  const target = path.join(fs.realpathSync(VAULT), 'Mako', 'Projects', 'AgentCommandCenter', 'Decisions.md');
  const badFs = Object.assign(Object.create(fs), { readFileSync: (p, e) => { if (p === target) { const x = new Error('busy'); x.code = 'EBUSY'; throw x; } return fs.readFileSync(p, e); } });
  const r = make({ fs: badFs }).overview();
  eq(r.problems, [{ file: 'Mako/Projects/AgentCommandCenter/Decisions.md', detail: 'EBUSY' }], 'an unreadable rollup is listed in problems');
  eq(r.decisions.map((x) => x.source), ['repo', 'repo'], 'the repo decisions still show');
  const noRepo = make({ getRepoDecisionsFile: () => path.join(TMP, 'gone.md') }).overview();
  eq(noRepo.problems.map((p) => p.file), ['docs/DECISIONS.md'], 'a missing repo decisions log is named');
}

process.stdout.write('vault-knows: search finds a planted note, never outside the vault\n');
{
  const s = k.search('HERON-marmalade');
  assert(s.ok === true, 'search runs');
  eq(s.results.map((x) => [x.title, x.folder, x.line]), [['Planted', 'Notes', 3]], 'one hit: the planted note, line 3');
  eq(s.results[0].snippet, 'The heron-marmalade protocol lives here.', 'the matching line as a snippet');
  assert(!s.results.some((x) => /obsidian/i.test(x.folder)), 'the .obsidian dot folder is skipped');
  if (symlinkOk) assert(!s.results.some((x) => x.folder === 'Linked'), 'a junction or symlink out of the vault is not followed');
  else assert(true, 'symlink not creatable here: the walk test above still covers dot folders');
  eq(k.search('x').reason, V.REASON.QUERY, 'a one-character query is refused');
  eq(k.search('a'.repeat(V.MAX_QUERY + 1)).reason, V.REASON.QUERY, 'an over-long query is refused');
  eq(k.search(42).reason, V.REASON.QUERY, 'a non-text query is refused');
  put('Notes/Codes.md', '---\nmako-lines: "abad1dea 0badf00d"\n---\nPlain words.\n');
  eq(k.search('abad1dea').results.length, 0, "a task note's own line codes (mako-lines) are never found");
  fs.rmSync(path.join(VAULT, 'Notes', 'Codes.md'));
  const byName = k.search('planted');
  eq(byName.results.map((x) => x.title), ['Planted'], 'a file name match counts');
  let t = NOW.getTime();
  const slow = make({ now: () => new Date((t += 400)) }).search('heron');
  eq(slow.partial, 'time limit', 'a slow search stops at its time budget and says so');
  const many = make().search('a');
  eq(many.reason, V.REASON.QUERY, 'guard: single letters never scan the vault');
}

process.stdout.write('vault-knows: links open only files this module served, inside the vault\n');
{
  const k2 = make();
  eq(k2.servedLink('Notes/Planted.md').reason, V.REASON.LINK, 'a link not yet served is refused');
  k2.search('heron');
  const ok = k2.servedLink('Notes/Planted.md');
  assert(ok.ok === true && ok.file === path.join(fs.realpathSync(VAULT), 'Notes', 'Planted.md'), 'a served link resolves inside the vault');
  eq(k2.servedLink('../outside/secret.md').reason, V.REASON.LINK, 'a traversal is refused');
  k2._served.set('../outside/secret.md', true);
  eq(k2.servedLink('../outside/secret.md').reason, V.REASON.LINK, 'even a served-looking traversal is refused by the path check');
  k2.overview();
  const repo = k2.servedLink('repo:docs/DECISIONS.md');
  eq([repo.ok, repo.file], [true, REPO_DECISIONS], 'the repo decisions log opens once shown');
  if (symlinkOk) {
    const swapped = put('Notes/Swap.md', 'heron swap\n');
    k2.search('heron swap');
    fs.unlinkSync(swapped);
    fs.symlinkSync(path.join(OUTSIDE, 'secret.md'), swapped);
    eq(k2.servedLink('Notes/Swap.md').reason, V.REASON.LINK, 'a served note swapped for a link out of the vault is refused');
  } else {
    assert(true, 'symlink not creatable here');
  }
  assert(V.obsidianUri('C:\\Vault\\Notes\\A b.md') === 'obsidian://open?path=C%3A%5CVault%5CNotes%5CA%20b.md', 'the Obsidian URI encodes the whole path');
}

process.stdout.write('vault-knows: each limit holds, newest notes first, linked Mako folders refused\n');
{
  const V2 = path.join(TMP, 'Limits-Vault');
  const put2 = (rel, text) => { const f = path.join(V2, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  const mk = (limits) => make({ getVaultDir: () => V2, limits });
  for (let i = 0; i < 6; i += 1) put2(`Mako/Projects/AgentCommandCenter/Tasks/2026-${String(7 + i).padStart(2, '0')}/2026-${String(7 + i).padStart(2, '0')}-01 R-${i} Note ${i}.md`, note({ title: `Month ${7 + i}` }, 'otter-lantern\n'));
  // Per-file size: a note over the cap is named, never searched.
  put2('Big/huge.md', `otter-lantern ${'x'.repeat(600)}\n`);
  let s = mk({ fileBytes: 500 }).search('otter-lantern');
  assert(s.problems.some((p) => p.file === 'Big/huge.md' && /larger than 500 bytes/.test(p.detail)), 'a note over the per-file size cap is named in problems');
  assert(!s.results.some((r) => r.folder === 'Big'), 'and is not searched');
  // Result cap.
  s = mk({ results: 3 }).search('otter-lantern');
  eq([s.results.length, s.partial], [3, 'result limit'], 'the result cap stops search and names it');
  // Size cap across files.
  s = mk({ searchBytes: 40 }).search('otter-lantern');
  eq(s.partial, 'size limit', 'the total-bytes cap stops search and names it');
  // Depth cap.
  put2(`Deep/${Array.from({ length: 4 }, (_, i) => `d${i}`).join('/')}/deep.md`, 'otter-lantern deep\n');
  s = mk({ depth: 2 }).search('otter-lantern deep');
  eq([s.results.length, s.partial], [0, 'folder depth limit'], 'the folder depth cap stops the walk and names it');
  // File-count cap on the session notes: the newest months win.
  const capped = mk({ walkFiles: 2 }).overview();
  eq(capped.sessions.map((x) => x.title), ['Month 12', 'Month 11'], 'under the file-count cap the newest session notes are listed, not the oldest');
  assert(/file count limit/.test(capped.partial || ''), 'and the cap is named');
  eq(mk({}).overview().sessions.map((x) => x.title).slice(0, 2), ['Month 12', 'Month 11'], 'uncapped, newest first too');
  // A linked Mako/Projects/AgentCommandCenter/Tasks (or Mako) is refused, never read through.
  const OUT2 = path.join(TMP, 'outside-tasks');
  fs.mkdirSync(path.join(OUT2, '2026-12'), { recursive: true });
  fs.writeFileSync(path.join(OUT2, '2026-12', '2026-12-09 X-1 Outside.md'), note({ title: 'Outside note' }, '## Unsure\n\n- outside unsure line\n'));
  const V3 = path.join(TMP, 'Linked-Vault');
  fs.mkdirSync(path.join(V3, 'Mako', 'Briefs'), { recursive: true });
  fs.mkdirSync(path.join(V3, 'Mako', 'Projects', 'AgentCommandCenter'), { recursive: true });
  let linked = true;
  try { fs.symlinkSync(OUT2, path.join(V3, 'Mako', 'Projects', 'AgentCommandCenter', 'Tasks'), 'junction'); } catch { linked = false; }
  if (linked) {
    const o = make({ getVaultDir: () => V3 }).overview();
    eq([o.ok, o.sessions.length, o.unsure.length], [true, 0, 0], 'a linked Mako/Projects/AgentCommandCenter/Tasks is not read: no session notes or Unsure lines from outside');
    assert(o.problems.some((p) => p.file === 'Mako/Projects/AgentCommandCenter/Tasks' && p.detail === 'a link, not followed'), 'and the link is named in problems');
    const OUT3 = path.join(TMP, 'outside-mako');
    fs.mkdirSync(path.join(OUT3, 'Briefs'), { recursive: true });
    fs.writeFileSync(path.join(OUT3, 'Briefs', `${TODAY}.md`), '- outside brief line\n');
    fs.mkdirSync(path.join(OUT3, 'Projects', 'AgentCommandCenter'), { recursive: true });
    fs.writeFileSync(path.join(OUT3, 'Projects', 'AgentCommandCenter', 'Decisions.md'), '- 2026-12-09 · outside decision\n');
    const V4 = path.join(TMP, 'Linked-Mako-Vault');
    fs.mkdirSync(V4, { recursive: true });
    fs.symlinkSync(OUT3, path.join(V4, 'Mako'), 'junction');
    const o4 = make({ getVaultDir: () => V4 }).overview();
    assert(o4.brief.state === 'error' && /a link, not followed/.test(o4.brief.detail), 'a linked Mako/ is not read for the brief; it is named');
    assert(!o4.decisions.some((x) => x.source === 'vault'), 'nor for the decisions rollup');
  } else {
    process.stdout.write('  (links can\'t be created here: the linked-folder checks run on Windows CI)\n');
  }
  // A link inside a walked folder is named, not dropped.
  if (symlinkOk) {
    const s2 = make({}).search('heron-marmalade');
    assert(s2.problems.some((p) => p.file === 'Linked' && p.detail === 'a link, not followed'), 'a link met by the walk is named in problems');
  }
}

process.stdout.write('vault-knows: text is cleaned\n');
{
  eq(V.clean('a\u0000b\u202ec\u200bd\n e'), 'abcd e', 'control and direction characters removed, whitespace folded');
  eq(V.clean('x'.repeat(400)).length, 300, 'long text is cut');
  eq(V.plainLinks('see [[Mako/A|the A note]] and [b](http://x)'), 'see the A note and b', 'wiki and Markdown links become their labels');
  eq(V.frontMatter('\ufeff---\ntitle: x\n---\nbody'), { fields: { title: 'x' }, front: 'title: x', body: 'body' }, 'front matter with a byte-order mark');
}

process.stdout.write('vault-knows: a whole note, never cut short without saying so\n');
{
  const root = path.join(TMP, 'long-vault');
  const put3 = (rel, text) => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  // A 45-line evening summary, like the real one that lost its "Still blocked" list at line 14.
  const body = ['# Evening summary, 2026-12-08', '## Merged today'];
  for (let i = 1; i <= 38; i += 1) body.push(`- #${i} merged thing ${i}`);
  body.push('## Still blocked', '- #900 waits for Blue', '- #901 waits for a key', '- #902 waits for H1', '- #903 last line');
  put3('Mako/Summaries/2026-12-08.md', body.join('\n') + '\n');
  const kk = V.createVaultKnows({ fs, now: () => new Date(2026, 11, 9, 9, 0), getVaultDir: () => root, getRepoDecisionsFile: () => null, isWin: false });
  const s = kk.overview().summary;
  eq(s.lines.length, 45, 'all 45 lines of the summary are kept');
  eq(s.lines[s.lines.length - 1], '#903 last line', 'the last line of "Still blocked" is there');
  eq(s.heads, [0, 1, 40], 'the headings are marked as headings');
  eq(s.more, 0, 'nothing was cut, so no "more lines" count');
  const huge = ['# Huge'];
  for (let i = 1; i <= 450; i += 1) huge.push(`line ${i}`);
  put3('Mako/Summaries/2026-12-08.md', huge.join('\n') + '\n');
  const h2 = kk.overview().summary;
  eq([h2.lines.length, h2.more, h2.link], [400, 51, 'Mako/Summaries/2026-12-08.md'], 'past the 400-line safety limit, the count of lines left out and the link are given');
}

process.stdout.write('vault-knows: S84, the latest evening summary\n');
{
  const root = path.join(TMP, 'summary-vault');
  const put2 = (rel, text) => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  put2('Mako/Summaries/2026-12-08.md', '# Evening summary, 2026-12-08\n');
  const at = (h, m) => V.createVaultKnows({ fs, now: () => new Date(2026, 11, 9, h, m), getVaultDir: () => root, getRepoDecisionsFile: () => null, isWin: false });
  let s = at(21, 59).overview().summary;
  eq([s.state, s.date, s.lines[0]], ['ok', '2026-12-08', 'Evening summary, 2026-12-08'], 'before today\'s summary exists, yesterday\'s shows');
  put2('Mako/Summaries/2026-12-09.md', '# Evening summary, 2026-12-09\n');
  s = at(22, 1).overview().summary;
  eq([s.state, s.date], ['ok', '2026-12-09'], 'once today\'s exists, it wins over yesterday\'s');
  fs.rmSync(path.join(root, 'Mako', 'Summaries', '2026-12-09.md'));
  fs.mkdirSync(path.join(root, 'Mako', 'Summaries', '2026-12-09.md'));
  s = at(22, 1).overview().summary;
  eq([s.state, s.date], ['error', '2026-12-09'], 'an unreadable summary is named, never skipped to yesterday\'s');
  fs.rmSync(path.join(root, 'Mako', 'Summaries'), { recursive: true });
  s = at(22, 1).overview().summary;
  eq([s.state, s.date], ['none', '2026-12-09'], 'no summary: none, with today\'s date');
}

process.stdout.write('vault-knows: issue #743, the panel reads this app\'s own project folder (D-169)\n');
{
  const root = path.join(TMP, 'projects-vault');
  const putP = (rel, text) => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  putP('Mako/Projects/Mako/Decisions.md', '- 2026-12-09 · Mako project decision · [[Mako/Projects/Mako/Tasks/2026-12/2026-12-09 AgentCommandCenter-743 Fix|Fix]]\n');
  putP('Mako/Projects/Mako/Tasks/2026-12/2026-12-09 AgentCommandCenter-743 Fix.md', note({ title: 'Mako project note', date: '2026-12-09' }, '## Unsure\n\n- Mako project unsure line\n'));
  putP('Mako/Projects/client-site/Decisions.md', '- 2026-12-09 · Client decision\n');
  putP('Mako/Projects/client-site/Tasks/2026-12/2026-12-09 client-site-1 Client.md', note({ title: 'Client note' }, '## Unsure\n\n- client unsure line\n'));
  putP('Mako/Decisions.md', '- 2026-12-09 · Old-layout decision\n');
  putP('Mako/Tasks/2026-12/2026-12-09 X-1 Old.md', note({ title: 'Old-layout note' }, '## Unsure\n\n- old-layout unsure line\n'));
  const mk = (getProject) => V.createVaultKnows({ fs, now: () => NOW, getVaultDir: () => root, getRepoDecisionsFile: () => null, isWin: false, getProject });
  const o = mk(() => ({ ok: true, name: 'Mako', from: 'config' })).overview();
  eq(o.project, { name: 'Mako', state: 'ok', detail: '' }, 'the project the config names is read');
  eq(o.decisions.map((x) => x.text), ['Mako project decision'], "its Decisions.md only: no other project's, not the old Mako/Decisions.md");
  eq(o.decisions[0].link, 'Mako/Projects/Mako/Tasks/2026-12/2026-12-09 AgentCommandCenter-743 Fix.md', 'a decision links its task note in the project folder');
  eq(o.sessions.map((x) => x.title), ['Mako project note'], "its Tasks only: no other project's notes, not the old Mako/Tasks");
  eq(o.unsure.map((x) => x.text), ['Mako project unsure line'], "Unsure lines come from its notes only");
  eq(o.problems, [], 'no problems');
  const none = mk(() => ({ ok: true, name: 'AgentCommandCenter', from: 'default' })).overview();
  eq([none.project.state, none.project.name, none.sessions.length, none.decisions.length, none.unsure.length], ['none', 'AgentCommandCenter', 0, 0, 0], 'a project folder not written yet: state "none", nothing read from elsewhere');
  eq(none.problems, [], 'and it is not an error');
  const dflt = V.createVaultKnows({ fs, now: () => NOW, getVaultDir: () => root, getRepoDecisionsFile: () => null, isWin: false }).overview();
  eq(dflt.project.name, 'AgentCommandCenter', 'with no getProject, the project is the repository\'s name');
  const bad = mk(() => ({ ok: false, detail: 'vault-memory.json: not valid JSON' })).overview();
  eq([bad.project.state, bad.sessions.length, bad.decisions.length], ['error', 0, 0], 'a config that can\'t be read: state "error", no project read');
  eq(bad.problems, [{ file: 'vault-memory.json', detail: 'not valid JSON' }], 'and it is named in problems, the file named once');
  const thrown = mk(() => { throw new Error('APPDATA is not set'); }).overview();
  eq([thrown.project.state, thrown.problems.length], ['error', 1], 'a getProject that throws is named, never read as the default');
  const traversal = mk(() => ({ ok: true, name: '..' })).overview();
  eq([traversal.project.state, traversal.project.detail], ['error', 'the project name is not one folder name'], 'a project name that is not one folder name is refused, with that reason');
  fs.mkdirSync(path.join(root, 'Mako', 'Projects', 'odd'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Mako', 'Projects', 'odd-file'), 'x');
  const notDir = mk(() => ({ ok: true, name: 'odd-file' })).overview();
  eq([notDir.project.state, notDir.project.detail], ['error', 'not a folder'], 'a project path that is a file is named');
  if (symlinkOk) {
    const out = path.join(TMP, 'outside-project');
    fs.mkdirSync(path.join(out, 'Tasks', '2026-12'), { recursive: true });
    fs.writeFileSync(path.join(out, 'Decisions.md'), '- 2026-12-09 · outside project decision\n');
    fs.symlinkSync(out, path.join(root, 'Mako', 'Projects', 'Linked'), 'junction');
    const l = mk(() => ({ ok: true, name: 'Linked' })).overview();
    eq([l.project.state, l.project.detail, l.decisions.length], ['error', 'a link, not followed', 0], 'a linked project folder is not read, and is named');
    assert(l.problems.some((p) => p.file === 'Mako/Projects/Linked' && p.detail === 'a link, not followed'), 'and the link is listed in problems');
    const root2 = path.join(TMP, 'linked-projects-vault');
    fs.mkdirSync(path.join(root2, 'Mako'), { recursive: true });
    fs.symlinkSync(path.join(root, 'Mako', 'Projects'), path.join(root2, 'Mako', 'Projects'), 'junction');
    const lp = V.createVaultKnows({ fs, now: () => NOW, getVaultDir: () => root2, getRepoDecisionsFile: () => null, isWin: false, getProject: () => ({ ok: true, name: 'Mako' }) }).overview();
    eq([lp.project.state, lp.project.detail, lp.sessions.length], ['error', 'Mako/Projects: a link, not followed', 0], 'a linked Mako/Projects is not read: the folder above the project is named');
    assert(lp.problems.some((p) => p.file === 'Mako/Projects'), 'and listed in problems');
  } else {
    assert(true, 'links can\'t be created here: the linked-project check runs on Windows CI');
  }
}

process.stdout.write('vault-knows: issue #743, what S48 writes is what the panel reads\n');
{
  const core = require('../../scripts/lib/vault-memory-core');
  const root = path.join(TMP, 's48-written-vault');
  const notePathRel = `${core.tasksDir('AgentCommandCenter')}/2026-12/2026-12-09 AgentCommandCenter-743 Fix 743.md`;
  const idx = { notes: [{ key: 'pr:ABlueAI/AgentCommandCenter#743', date: '2026-12-09', path: notePathRel, title: 'Fix 743', decisions: ['Read the project folder'], supersedes: [] }], supersededBy: new Map() };
  const putS = (rel, text) => { const f = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  putS(core.decisionsFile('AgentCommandCenter'), core.renderDecisions(idx, 'AgentCommandCenter'));
  putS(notePathRel, note({ title: 'Fix 743', date: '2026-12-09' }, 'Body.\n'));
  const o = V.createVaultKnows({ fs, now: () => NOW, getVaultDir: () => root, getRepoDecisionsFile: () => null, isWin: false }).overview();
  eq(o.decisions.map((x) => [x.date, x.text, x.link]), [['2026-12-09', 'Read the project folder', notePathRel]], "a rollup made by S48's own renderDecisions is listed, linked to its task note");
  eq(o.sessions.map((x) => x.link), [notePathRel], "a note at S48's own tasksDir path is listed");
}

process.stdout.write('vault-knows: projectFromDefaultConfig, the line main.js runs\n');
{
  const dir = path.join(TMP, 'default-config');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'vault-memory.json');
  fs.writeFileSync(f, '{"projects":{"ABlueAI/AgentCommandCenter":"Mako"}}');
  eq(V.projectFromDefaultConfig(fs, { MAKO_VAULT_MEMORY_CONFIG: f }, 'linux'), { ok: true, name: 'Mako', from: 'config' }, "it reads the file S48's defaultConfigPath gives");
  fs.mkdirSync(path.join(dir, 'appdata', 'command-center'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'appdata', 'command-center', 'vault-memory.json'), '{"projects":{"ABlueAI/AgentCommandCenter":"FromAppData"}}');
  eq(V.projectFromDefaultConfig(fs, { APPDATA: path.join(dir, 'appdata') }, 'win32').name, 'FromAppData', 'on Windows: %APPDATA%\\command-center\\vault-memory.json');
  let threw = false;
  try { V.projectFromDefaultConfig(fs, {}, 'win32'); } catch { threw = true; }
  assert(threw, 'on Windows with APPDATA unset it throws');
  const o = V.createVaultKnows({ fs, now: () => NOW, getVaultDir: () => VAULT, getRepoDecisionsFile: () => null, isWin: false, getProject: () => V.projectFromDefaultConfig(fs, {}, 'win32') }).overview();
  eq([o.ok, o.project.state, o.problems.length], [true, 'error', 1], 'and the panel names that as an error, never as the default');
  const mainJs = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert(/getProject: \(\) => vaultProjectFromDefaultConfig\(fs\)/.test(mainJs) && /projectFromDefaultConfig: vaultProjectFromDefaultConfig \} = require\('\.\/composer\/vault-knows'\)/.test(mainJs), "main.js passes getProject from S48's config to the panel");
}

process.stdout.write('vault-knows: projectFromConfig reads S48\'s projects map\n');
{
  const dir = path.join(TMP, 'config');
  fs.mkdirSync(dir, { recursive: true });
  const cfg = (text) => { const f = path.join(dir, `c${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(f, text); return f; };
  eq(V.projectFromConfig(fs, path.join(dir, 'missing.json')), { ok: true, name: 'AgentCommandCenter', from: 'default' }, 'no config file: the repository\'s name');
  eq(V.projectFromConfig(fs, null), { ok: true, name: 'AgentCommandCenter', from: 'default' }, 'no config path: the repository\'s name');
  eq(V.projectFromConfig(fs, cfg('{"vault":"D:/v"}')), { ok: true, name: 'AgentCommandCenter', from: 'default' }, 'no projects map: the repository\'s name');
  eq(V.projectFromConfig(fs, cfg('\ufeff{"projects":{"ABlueAI/AgentCommandCenter":"Mako"}}')), { ok: true, name: 'Mako', from: 'config' }, 'the map names this repository\'s folder (a byte-order mark is fine)');
  eq(V.projectFromConfig(fs, cfg('{"projects":{"ABlueAI/Other":"Other"}}')).name, 'AgentCommandCenter', 'a map that names only other repositories: the default');
  eq(V.projectFromConfig(fs, cfg('{"projects":{"ABlueAI/AgentCommandCenter":"../x"}}')).ok, false, 'a project that is not a folder name is refused');
  eq(V.projectFromConfig(fs, cfg('{"projects":["Mako"]}')).ok, false, 'a projects list, not a map, is refused');
  eq(V.projectFromConfig(fs, cfg('not json')), { ok: false, detail: 'vault-memory.json: not valid JSON' }, 'a damaged file is refused by name');
  eq(V.projectFromConfig(fs, cfg('[1]')).ok, false, 'a file that is not a JSON object is refused');
  eq(V.projectFromConfig(fs, cfg('{"projects":{"ABlueAI/AgentCommandCenter":"Mako","ABlueAI/Other":"../y"}}')).ok, false, "a bad entry for another repository is refused too, as S48's loadConfig refuses the whole file");
  eq(V.projectFromConfig(fs, cfg('{"projects":{"not a repo":"Mako"}}')).ok, false, 'a key that is not owner/name is refused');
  const lockedFs = { readFileSync: () => { const e = new Error('locked'); e.code = 'EBUSY'; throw e; } };
  eq(V.projectFromConfig(lockedFs, path.join(dir, 'x.json')), { ok: false, detail: 'vault-memory.json: EBUSY' }, 'a file that can\'t be read is refused, never read as the default');
}

fs.rmSync(TMP, { recursive: true, force: true });
process.stdout.write(`\nvault-knows: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
