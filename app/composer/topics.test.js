'use strict';
// Run: node app/composer/topics.test.js
// S82: Topics (V13) against a fixture vault on disk. "new topic" and "close topic" work by phrase;
// each topic is one vault note and the index lists every open one; a topic survives a Composer pane
// restart (a fresh store reads it back) and a ledger restore (S76's real recovery card gives each of
// its sessions a true state); writes stay inside Mako/Topics, are atomic, and refuse a linked folder;
// a note that can't be read is named, never dropped.

const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('./topics');
const { createVaultKnows } = require('./vault-knows');
const { createEventLog } = require('./event-log');
const { recoveryCard } = require('./recovery');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-topics-'));
const VAULT = path.join(TMP, 'Mako-Vault');
fs.mkdirSync(VAULT);
const NOW = new Date(2026, 11, 9, 10, 0);
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const S3 = '33333333-3333-4333-8333-333333333333';

function store(over) {
  const o = over || {};
  const fsx = o.fs || fs;
  const knows = createVaultKnows({ fs: fsx, now: () => NOW, getVaultDir: o.getVaultDir || (() => VAULT), isWin: false });
  return T.createTopics({ fs: fsx, now: o.now || (() => NOW), openVault: knows.openVault });
}
const read = (rel) => fs.readFileSync(path.join(VAULT, ...rel.split('/')), 'utf8');

process.stdout.write('topics: phrases\n');
{
  eq(T.parsePhrase('new topic: Video Scout captions'), { action: 'new', name: 'Video Scout captions' }, '"new topic: ..."');
  eq(T.parsePhrase('  New Topic Video Scout captions.'), { action: 'new', name: 'Video Scout captions' }, 'case, no colon, a trailing full stop');
  eq(T.parsePhrase('close topic video scout captions'), { action: 'close', name: 'video scout captions' }, '"close topic ..."');
  eq(T.parsePhrase('close the topic "Brain tab"'), { action: 'close', name: 'Brain tab' }, '"close the topic" with quotes');
  eq(T.parsePhrase('new topic - HighLevel watcher'), { action: 'new', name: 'HighLevel watcher' }, 'a dash after "topic"');
  eq(T.parsePhrase('new topic:'), { action: 'new', name: null }, 'no name: a topic phrase with an invalid name, so Blue is told why');
  eq(T.parsePhrase('new topic: !!!'), { action: 'new', name: null }, 'a name with no letter or digit is named as invalid');
  eq(T.parsePhrase('start'), null, '"start" (Tier 2) is never a topic phrase');
  eq(T.parsePhrase('start topic X'), null, 'only "new" and "close" open and close topics');
  eq(T.parsePhrase('please close topic X'), null, 'the phrase must start the message');
  eq(T.parsePhrase(`new topic: ${'a'.repeat(90)}`), { action: 'new', name: null }, 'a name over 80 characters is refused');
  eq(T.slugOf('Video Scout: captions & co.'), 'video-scout-captions-co', 'slug: a-z, 0-9 and dashes');
  eq(T.slugOf('../../etc'), 'etc', 'a slug never carries a path');
}

process.stdout.write('topics: "new topic" and "close topic" by phrase write the note and the index\n');
{
  const s = store();
  const listEmpty = s.list();
  eq([listEmpty.ok, listEmpty.topics], [true, []], 'no Topics folder yet: an empty list, not an error');
  const r = s.handlePhrase('new topic: Video Scout captions', { repo: 'AgentCommandCenter' });
  eq([r.ok, r.action, r.topic.slug, r.topic.state, r.topic.repo, r.topic.opened], [true, 'new', 'video-scout-captions', 'working', 'AgentCommandCenter', '2026-12-09'], 'new topic is created, working');
  const text = read('Mako/Topics/video-scout-captions.md');
  assert(/^---\nmako-topic: video-scout-captions\nname: "Video Scout captions"\nrepo: AgentCommandCenter\nstate: working\nnext: ""\n/.test(text), 'the note has its front matter (free text as quoted YAML scalars)');
  assert(/## Decisions[\s\S]*## Next[\s\S]*## Unsure/.test(text), 'the note has Decisions, Next and Unsure sections');
  assert(/\[\[Mako\/Topics\/video-scout-captions\|Video Scout captions\]\] · working · AgentCommandCenter/.test(read('Mako/Topics.md')), 'the index lists it');
  eq(s.handlePhrase('new topic: video scout CAPTIONS').reason, T.REASON.EXISTS, 'the same topic twice is refused');
  s.handlePhrase('new topic: Brain tab');
  eq(s.list().topics.map((t) => t.name), ['Brain tab', 'Video Scout captions'], 'two open topics, by name');
  const c = s.handlePhrase('close topic video scout captions');
  eq([c.ok, c.action, c.topic.state, c.topic.closed], [true, 'close', 'done', '2026-12-09'], 'close topic marks it done with the date');
  assert(!/video-scout-captions/.test(read('Mako/Topics.md')), 'the index no longer lists a closed topic');
  assert(fs.existsSync(path.join(VAULT, 'Mako', 'Topics', 'video-scout-captions.md')), 'its note stays in the vault');
  eq(s.handlePhrase('close topic video scout captions').reason, T.REASON.CLOSED, 'closing it again is refused');
  eq(s.handlePhrase('close topic nothing like this').reason, T.REASON.NOT_FOUND, 'closing an unknown topic is refused');
  eq(s.handlePhrase('what is going on?').reason, T.REASON.NOT_A_PHRASE, 'other text is not a topic phrase');
  eq(s.handlePhrase('new topic: ???').reason, T.REASON.NAME, 'an invalid name is named');
}

process.stdout.write('topics: a reopened topic keeps its notes\n');
{
  const s = store();
  const f = path.join(VAULT, 'Mako', 'Topics', 'video-scout-captions.md');
  fs.writeFileSync(f, read('Mako/Topics/video-scout-captions.md').replace('## Decisions\n', '## Decisions\n\n- Keep captions as SRT\n'));
  const r = s.handlePhrase('new topic: Video Scout captions');
  eq([r.ok, r.reopened, r.topic.state, r.topic.closed], [true, true, 'working', ''], 'a closed topic opens again');
  assert(read('Mako/Topics/video-scout-captions.md').includes('- Keep captions as SRT'), 'its Decisions are kept');
}

process.stdout.write('topics: a topic survives a Composer pane restart and a ledger restore\n');
{
  const s = store();
  eq(s.update('Brain tab', { addSession: S1 }).ok, true, 'a session joins the topic');
  eq(s.update('Brain tab', { addSession: S2, next: 'Wire the panel', holder: 'mako', state: 'needs_you' }).topic.sessions, [S1, S2], 'two sessions');
  // The Composer pane restarts: nothing in memory survives, a fresh store reads the vault.
  const after = store().list().topics.find((t) => t.slug === 'brain-tab');
  eq([after.state, after.next, after.holder, after.sessions], ['needs_you', 'Wire the panel', 'mako', [S1, S2]], 'a fresh store reads the same topic back');
  assert(/Brain tab\]\] · needs you · next: Wire the panel · held by mako · 2 sessions/.test(read('Mako/Topics.md')), 'the index the Composer reads on restart lists it');
  // The PC restarts: S76's run ledger (the event log) brings the panes back.
  const logDir = path.join(TMP, 'composer');
  fs.mkdirSync(logDir);
  let t0 = Date.parse('2026-12-09T09:00:00Z');
  const log = createEventLog({ dir: logDir, fs, now: () => new Date((t0 += 1000)) });
  eq(log.readBack().state, 'ok', 'a new event log reads back empty');
  const intent = (lane, session) => ({ kind: 'intent', action: 'start', task_id: 'brain', lane_id: lane, provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, session_id: session, repo: 'AgentCommandCenter' });
  for (const r of [intent('lane-1', S1), { kind: 'state', pane_id: 'pane-1', to: 'working', task_id: 'brain', lane_id: 'lane-1' }, intent('lane-2', S2), { kind: 'state', pane_id: 'pane-2', to: 'working', task_id: 'brain', lane_id: 'lane-2' }]) {
    const a = log.append(r);
    assert(a.ok !== false, `fixture record appended (${r.kind}${a.ok === false ? `: ${a.reason}` : ''})`);
  }
  const card = recoveryCard(log.readBack(), new Map([['pane-1', { state: 'working' }]]), { fencedRoles: new Set(), phraseCheck: false });
  eq(card.tasks.map((x) => [x.session_id, x.true_state]), [[S1, 'resumed'], [S2, 'pane_gone']], 'the recovery card, from the real fold');
  eq(T.withLedger(after, card.tasks).map((x) => [x.session_id, x.state]), [[S1, 'resumed'], [S2, 'pane_gone']], "the topic's sessions take their true states from the ledger");
  const s3 = store().update('Brain tab', { addSession: S3 });
  eq(T.withLedger(s3.topic, card.tasks).map((x) => x.state), ['resumed', 'pane_gone', 'not_in_ledger'], 'a session the ledger never saw says so');
  eq(store().update('Brain tab', { removeSession: S3 }).topic.sessions, [S1, S2], 'a session can leave the topic');
}

process.stdout.write('topics: field and name guards\n');
{
  const s = store();
  eq(s.update('Brain tab', { state: 'merged' }).reason, T.REASON.FIELD, 'an unknown state is refused');
  eq(s.update('Brain tab', { addSession: 'not-a-uuid' }).reason, T.REASON.FIELD, 'a session that is not a UUID is refused');
  eq(s.update('Brain tab', { holder: 'x\ny' }).reason, T.REASON.FIELD, 'a holder with a newline is refused');
  eq(s.update('Brain tab', { repo: '../x' }).reason, T.REASON.FIELD, 'a repo that is not a rail name is refused');
  eq(s.create('Repo test', { repo: 'a/b' }).reason, T.REASON.FIELD, 'create refuses a bad repo');
  const r = s.update('Brain tab', { next: 'line one\nstate: done\n---\n# heading' });
  assert(r.ok && !/\n/.test(r.topic.next), 'next is kept on one line');
  const text = read('Mako/Topics/brain-tab.md');
  eq((text.match(/^state: /gm) || []).length, 1, 'a newline in "next" adds no field');
  eq((text.match(/^---$/gm) || []).length, 2, 'and no front-matter fence');
  eq(store().list().topics.find((t) => t.slug === 'brain-tab').state, 'needs_you', 'the state read back is unchanged');
  const n = s.create('Name\nstate: done');
  eq([n.ok, n.topic.name, n.topic.state], [true, 'Name state: done', 'working'], 'a newline in a name stays inside the name');
}

process.stdout.write('topics: a bad note is named, never dropped\n');
{
  const dir = path.join(VAULT, 'Mako', 'Topics');
  fs.writeFileSync(path.join(dir, 'broken.md'), 'no front matter here\n');
  fs.writeFileSync(path.join(dir, 'mismatch.md'), '---\nmako-topic: other\nstate: working\n---\n');
  fs.writeFileSync(path.join(dir, 'badstate.md'), '---\nmako-topic: badstate\nstate: merged\n---\n');
  fs.writeFileSync(path.join(dir, 'Not A Slug.md'), '---\nmako-topic: x\n---\n');
  const l = store().list();
  eq(l.problems.map((p) => [p.file, p.detail]).sort(), [
    ['Mako/Topics/Not A Slug.md', 'file name is not a topic slug'],
    ['Mako/Topics/badstate.md', 'unknown state "merged"'],
    ['Mako/Topics/broken.md', 'no mako-topic field'],
    ['Mako/Topics/mismatch.md', 'mako-topic does not match the file name'],
  ], 'each bad note is listed with its reason');
  assert(l.topics.some((t) => t.slug === 'brain-tab'), 'the good topics still show');
  for (const f of ['broken.md', 'mismatch.md', 'badstate.md', 'Not A Slug.md']) fs.unlinkSync(path.join(dir, f));
}

process.stdout.write('topics: a hand-typed value Mako can not use is named, never erased (issue #974)\n');
{
  const V6 = path.join(TMP, 'Vault6');
  fs.mkdirSync(V6);
  const s6 = store({ getVaultDir: () => V6 });
  assert(s6.create('Hand typed', { repo: 'AgentCommandCenter' }).ok, 'a topic to edit by hand');
  const file = path.join(V6, 'Mako', 'Topics', 'hand-typed.md');
  const good = fs.readFileSync(file, 'utf8');
  for (const [field, line, bad, words] of [
    ['repo', 'repo: AgentCommandCenter', 'repo: clients/acme', 'the repo "clients/acme" is not a project folder\'s name'],
    ['holder', 'holder: mako', 'holder: Blue & Mako', 'the holder "Blue & Mako" is longer than 40 characters or has characters Mako does not use'],
    ['opened', 'opened: 2026-12-09', 'opened: Dec 9', 'the opened date "Dec 9" is not written like 2026-12-31'],
    ['closed', 'closed: ', 'closed: soon', 'the closed date "soon" is not written like 2026-12-31'],
    ['sessions', 'sessions: ', `sessions: ${Array(21).fill(S1).join(', ')}`, 'more than 20 sessions'],
    ['name', 'name: "Hand typed"', `name: "Hand typed ${'n'.repeat(70)}"`, 'the name is longer than 80 characters'],
    ['next', 'next: ""', `next: ${'n'.repeat(301)}`, 'the next step is longer than 300 characters'],
  ]) {
    const edited = good.replace(`\n${line}\n`, `\n${bad}\n`);
    assert(edited !== good, `${field}: the note was edited`);
    fs.writeFileSync(file, edited);
    const l = s6.list();
    eq([l.topics.length, l.problems], [0, [{ file: 'Mako/Topics/hand-typed.md', detail: words }]], `${field}: the note is named with what is wrong`);
    for (const r of [s6.update('Hand typed', { next: 'x' }), s6.close('Hand typed'), s6.create('Hand typed')]) {
      assert(!r.ok && String(r.detail).includes(words), `${field}: a change is refused with the same words`);
    }
    assert(/## Could not be read\n\n- Mako\/Topics\/hand-typed\.md\n/.test(fs.readFileSync(path.join(V6, 'Mako', 'Topics.md'), 'utf8')), `${field}: the index names the note too`);
    eq(fs.readFileSync(file, 'utf8'), edited, `${field}: and what was typed is still in the note`);
  }
  fs.writeFileSync(file, good.replace('next: ""', `next: ${'n'.repeat(300)}`));
  eq(s6.list().topics.map((t) => t.next.length), [300], 'a next step of exactly 300 characters is taken whole');
  // Obsidian writes a list property over several lines; Mako reads one line, so it says so.
  const listed = good.replace('\nsessions: \n', `\nsessions:\n  - ${S1}\n`);
  fs.writeFileSync(file, listed);
  eq(s6.list().problems, [{ file: 'Mako/Topics/hand-typed.md', detail: '"sessions" is written over more than one line' }], 'a field of Mako\'s spread over lines is named');
  assert(!s6.close('Hand typed').ok && fs.readFileSync(file, 'utf8') === listed, 'and left as it is');
  // Properties Blue adds in Obsidian stay through every kind of save, in both line endings.
  const mine = 'tags:\n  - client\n\n- idea\n"my key": yes\n# a comment\naliases: [Hand, "Typed: two"]';
  for (const nl of ['\n', '\r\n']) {
    fs.writeFileSync(file, good.replace('\nstate: working\n', `\n${mine}\nstate: working\n`).replace(/\n/g, nl));
    for (const [what, act] of [['a change', () => s6.update('Hand typed', { next: 'x' })], ['closing', () => s6.close('Hand typed')], ['opening again', () => s6.create('Hand typed')]]) {
      const done = act();
      const text = fs.readFileSync(file, 'utf8');
      assert(done.ok && text.includes(`\n${mine}\n---\n`) && text.split('- client').length === 2, `${what} keeps the properties Blue added, once (${JSON.stringify(nl)})`);
    }
    eq([s6.list().topics.length, s6.list().problems], [1, []], 'and the note still reads');
  }
  // A closing "---" with a space after it still ends the properties, also with a "---" line below.
  for (const below of ['', '\nmy own text\n\n---\n\nmore of it\n']) {
    fs.writeFileSync(file, `${good.replace('\nsessions: \n---\n', `\nsessions: \n${mine}\n--- \n`)}${below}`);
    for (const next of ['a', 'b']) assert(s6.update('Hand typed', { next }).ok, 'a loosely closed note takes a change');
    const text = fs.readFileSync(file, 'utf8');
    assert(text.includes(`\n${mine}\n---\n`) && text.split('- client').length === 2, 'its added properties are kept, once');
    assert(text.endsWith(below) && text.split('# Hand typed').length === 2 && text.split('my own text').length === (below ? 2 : 1), 'and its text is there once');
  }
  fs.writeFileSync(file, good.replace('\nrepo: AgentCommandCenter\n', '\nrepo:\n').replace('\nholder: mako\n', '\nholder:\n'));
  eq([s6.list().topics.length, s6.list().problems], [1, []], 'empty values are fine');
  // A topic filled to its limit by Mako itself still reads, and can be closed.
  s6.create('Full');
  const ids = Array.from({ length: 21 }, (_, i) => S1.replace(/1$/, '').slice(0, -1) + String(i + 10));
  eq(ids.map((id) => s6.update('Full', { addSession: id }).ok), ids.map((_, i) => i < 20), '20 sessions join a topic, the 21st is refused');
  eq([s6.list().topics.find((t) => t.slug === 'full').sessions, s6.close('Full').ok], [ids.slice(0, 20), true], 'all 20 read back, and it closes');
  fs.unlinkSync(path.join(V6, 'Mako', 'Topics', 'full.md'));
  fs.writeFileSync(file, good);
  for (const repo of ['.', '..']) eq(s6.update('Hand typed', { repo }).reason, T.REASON.FIELD, `"${repo}" is never a project's name`);
  // The Composer's own rule for a project's name (contracts.js), so the two can't drift apart again.
  const { RepoName } = require('./contracts').schemas;
  for (const name of ['AgentCommandCenter', 'my.repo_1-x', 'My Project', '.', '..', 'a/b', 'x'.repeat(100), 'x'.repeat(101)]) {
    const takes = RepoName.safeParse(name).success;
    const label = JSON.stringify(name).slice(0, 24);
    fs.writeFileSync(file, good.replace('\nrepo: AgentCommandCenter\n', `\nrepo: ${name}\n`));
    eq(s6.list().topics.map((t) => t.repo), takes ? [name] : [], `${label}: a note is read as the Composer's rule says`);
    fs.writeFileSync(file, good);
    eq(s6.update('Hand typed', { repo: name }).ok, takes, `${label}: and a change follows it too`);
  }
}

process.stdout.write('topics: writes are atomic and refuse a linked folder\n');
{
  const failFs = Object.assign(Object.create(fs), { renameSync: () => { const e = new Error('locked'); e.code = 'EPERM'; throw e; } });
  const before = read('Mako/Topics/brain-tab.md');
  const r = store({ fs: failFs }).update('Brain tab', { next: 'changed' });
  eq([r.ok, r.reason, r.detail], [false, T.REASON.WRITE, 'EPERM'], 'a failed rename is named');
  eq(read('Mako/Topics/brain-tab.md'), before, 'the old note is untouched');
  eq(fs.readdirSync(path.join(VAULT, 'Mako', 'Topics')).filter((f) => f.includes('.tmp-')), [], 'no temporary file is left behind');
  const v2 = path.join(TMP, 'Vault2');
  const elsewhere = path.join(TMP, 'elsewhere');
  fs.mkdirSync(path.join(v2, 'Mako'), { recursive: true });
  fs.mkdirSync(elsewhere);
  let linked = true;
  try { fs.symlinkSync(elsewhere, path.join(v2, 'Mako', 'Topics'), 'junction'); } catch { linked = false; }
  if (linked) {
    const lr = store({ getVaultDir: () => v2 }).create('Anything');
    eq(lr.reason, T.REASON.FOLDER, 'Mako/Topics as a link is refused');
    eq(fs.readdirSync(elsewhere), [], 'nothing was written through the link');
    // Mako/ itself as a link: the first part of the chain is checked too.
    const v3 = path.join(TMP, 'Vault3');
    const elsewhere3 = path.join(TMP, 'elsewhere3');
    fs.mkdirSync(v3);
    fs.mkdirSync(elsewhere3);
    fs.symlinkSync(elsewhere3, path.join(v3, 'Mako'), 'junction');
    const lr3 = store({ getVaultDir: () => v3 }).create('Anything');
    eq(lr3.reason, T.REASON.FOLDER, 'Mako/ as a link is refused');
    eq(fs.readdirSync(elsewhere3), [], 'nothing was written through a linked Mako/');
  } else {
    // Windows CI can create junctions, so the two link checks above run there; here they can't.
    process.stdout.write('  (links can\'t be created here: the link checks run on Windows CI)\n');
  }
  // A plain file where Mako/Topics should be: refused, not written around.
  const v4 = path.join(TMP, 'Vault4');
  fs.mkdirSync(path.join(v4, 'Mako'), { recursive: true });
  fs.writeFileSync(path.join(v4, 'Mako', 'Topics'), 'not a folder\n');
  const fr = store({ getVaultDir: () => v4 }).create('Anything');
  eq(fr.reason, T.REASON.FOLDER, 'a file at Mako/Topics is refused');
  eq(fs.readFileSync(path.join(v4, 'Mako', 'Topics'), 'utf8'), 'not a folder\n', 'and left as it was');
  const noVault = store({ getVaultDir: () => path.join(TMP, 'none') }).handlePhrase('new topic: X');
  eq([noVault.ok, noVault.reason], [false, 'vault-not-readable'], 'a missing vault refuses the phrase visibly');
}

process.stdout.write('topics: free text is valid YAML; a failed index write is repaired on retry\n');
{
  const V5 = path.join(TMP, 'Vault5');
  fs.mkdirSync(V5);
  const s5 = store({ getVaultDir: () => V5 });
  const r = s5.create('Fix: login "now" please');
  eq(r.ok, true, 'a name with a colon and quotes is accepted');
  const text = fs.readFileSync(path.join(V5, 'Mako', 'Topics', `${r.topic.slug}.md`), 'utf8');
  assert(text.includes('\nname: "Fix: login \\"now\\" please"\n'), 'it is written as a double-quoted scalar, its quotes escaped');
  s5.update('Fix: login "now" please', { next: 'check: the token' });
  const t5 = s5.list().topics[0];
  eq([t5.name, t5.next], ['Fix: login "now" please', 'check: the token'], 'and reads back exactly');
  assert(fs.readFileSync(path.join(V5, 'Mako', 'Topics', `${r.topic.slug}.md`), 'utf8').includes('\nnext: "check: the token"\n'), 'the next step is quoted too');
  eq(T.quoted('a\\b', 50), '"a\\\\b"', 'a backslash is escaped');
  // The note saves, then the index rename fails (a locked file): the retry repairs the index.
  const lockIndex = Object.assign(Object.create(fs), {
    renameSync: (from, to) => { if (/Topics\.md$/.test(to)) { const e = new Error('locked'); e.code = 'EBUSY'; throw e; } return fs.renameSync(from, to); },
  });
  const locked = store({ fs: lockIndex, getVaultDir: () => V5 }).close('Fix: login "now" please');
  eq([locked.ok, locked.reason], [false, T.REASON.WRITE], 'closing while the index is locked: the note is saved, the index write fails');
  assert(/^the topic was saved; the index wasn't/.test(locked.detail), 'and says so');
  const indexFile = path.join(V5, 'Mako', 'Topics.md');
  assert(fs.readFileSync(indexFile, 'utf8').includes('Fix: login'), 'the index still lists the closed topic as open');
  const retry = s5.handlePhrase('close topic Fix: login "now" please');
  eq([retry.ok, retry.reason], [false, T.REASON.CLOSED], 'the retry is refused as already closed');
  assert(!fs.readFileSync(indexFile, 'utf8').includes('Fix: login') && fs.readFileSync(indexFile, 'utf8').includes('None.'), 'but the index is repaired: the topic is no longer listed as open');
  // A repair that can't write says so in the refusal.
  fs.writeFileSync(indexFile, 'stale\n');
  const still = store({ fs: lockIndex, getVaultDir: () => V5 }).handlePhrase('close topic Fix: login "now" please');
  assert(/the index could not be repaired \(EBUSY\)/.test(still.detail || ''), 'when the repair fails too, the refusal names it');
}

process.stdout.write('topics: the index\n');
{
  const idx = T.renderIndex([{ slug: 'a', name: 'A [x]|y', state: 'waiting', repo: '', next: '', holder: '', sessions: [] }]);
  assert(idx.includes('[[Mako/Topics/a|A  x  y]] · waiting'), 'brackets and pipes in a name can not break the wiki link');
  assert(T.renderIndex([]).includes('None.'), 'an empty index says so');
}

fs.rmSync(TMP, { recursive: true, force: true });
process.stdout.write(`\ntopics: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
