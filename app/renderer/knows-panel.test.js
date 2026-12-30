'use strict';
// Run: node app/renderer/knows-panel.test.js
// S82: the "What Mako knows" panel and the Topics list, drawn from real knows-read results over a
// fixture vault (vault-knows.js, topics.js). Every section shows; every line with a file has Open;
// Open, search, choose-vault and the topic box act only on Blue's own (trusted) event; a refused
// vault shows "Vault not readable" with the path and reason, never an empty panel; text only.
// Also pins app.js's wiring.

const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('./knows-panel');
const { createVaultKnows } = require('../composer/vault-knows');
const { createTopics } = require('../composer/topics');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

class Node {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.attrs = {}; this.className = ''; this._text = ''; this.listeners = {}; this.value = ''; this.hidden = false; }
  appendChild(c) { this.children.push(c); return c; }
  replaceChildren(...c) { this.children = c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  fire(t, ev) { for (const fn of this.listeners[t] || []) fn(ev || { type: t, preventDefault() {} }); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(' '); }
  all(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) c.all(pred, out); return out; }
}
const doc = { createElement: (t) => new Node(t) };
const blue = (type) => ({ isTrusted: true, type, preventDefault() {} });
const code = (type) => ({ isTrusted: false, type, preventDefault() {} });

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-knows-panel-'));
const VAULT = path.join(TMP, 'Vault');
const put = (rel, text) => { const f = path.join(VAULT, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
put('Mako/Briefs/2026-12-09.md', '# Brief\n- One thing first\n');
put('Mako/Projects/AgentCommandCenter/Decisions.md', '- 2026-12-07 · Vault syncs through Git\n');
put('Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-08 A-1 Receipts.md', '---\ntitle: Receipts <b>bold</b>\ndate: 2026-12-08\n---\n\n## Unsure\n- Timing on Windows\n');
const knows = createVaultKnows({ fs, now: () => new Date(2026, 11, 9), getVaultDir: () => VAULT, getRepoDecisionsFile: () => null, isWin: false });
const topics = createTopics({ fs, now: () => new Date(2026, 11, 9), openVault: knows.openVault });
topics.create('Brain tab', { repo: 'AgentCommandCenter' });
const READ = { ok: true, knows: knows.overview(), topics: topics.list() };

function handlers() {
  const calls = [];
  return {
    calls,
    onOpen: (link) => calls.push(['open', link]),
    onSearch: (q, e, done) => { calls.push(['search', q]); done(knows.search(q)); },
    onChooseVault: () => calls.push(['choose']),
    onPhrase: (t, e, done) => { calls.push(['phrase', t]); done(topics.handlePhrase(t)); },
    onClose: () => calls.push(['close']),
  };
}

process.stdout.write('knows-panel: the sections, from a fixture vault\n');
{
  const hd = handlers();
  const panel = P.renderKnows(doc, READ, hd);
  const sections = panel.all((n) => n.tagName === 'SECTION').map((n) => n.getAttribute('data-section'));
  eq(sections, ['brief', 'summary', 'numbers', 'decisions', 'sessions', 'unsure', 'topics', 'search'], 'brief, evening summary (S84), the Composer\'s numbers, decisions, session notes, unsure, topics and search');
  const text = panel.textContent;
  assert(text.includes('One thing first'), "today's brief");
  assert(text.includes('2026-12-07 · Vault syncs through Git'), 'a decision with its date');
  assert(text.includes('Receipts <b>bold</b>'), 'a session note title, markup shown as text');
  assert(text.includes('Timing on Windows'), 'an unsure line');
  assert(text.includes('Brain tab · working · AgentCommandCenter'), 'the topic with its state and repo');
  const opens = panel.all((n) => n.getAttribute && n.getAttribute('data-link'));
  eq(opens.map((n) => n.getAttribute('data-link')), [
    'Mako/Briefs/2026-12-09.md', 'Mako/Projects/AgentCommandCenter/Decisions.md', 'Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-08 A-1 Receipts.md',
    'Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-08 A-1 Receipts.md', 'Mako/Topics/brain-tab.md',
  ], 'every line with a file has an Open button: brief, decision, session note, unsure line, topic');
  assert(opens.every((n) => n.textContent === 'Open'), 'labelled Open');
  opens[0].fire('click', code('click'));
  eq(hd.calls, [], 'a click from code opens nothing');
  opens[0].fire('click', { isTrusted: true, preventDefault() {} });
  eq(hd.calls, [], '#779: a trusted event with no type opens nothing');
  opens[0].fire('click', blue('mousedown'));
  eq(hd.calls, [], '#779: a trusted event that is not a click opens nothing');
  opens[0].fire('click', blue('click'));
  eq(hd.calls, [['open', opens[0].getAttribute('data-link')]], "Blue's click opens the line's link");
}

process.stdout.write('knows-panel: S84, the evening summary and the jobs\' states\n');
{
  put('Mako/Summaries/2026-12-08.md', '---\ngithub: ok\n---\n# Evening summary, 2026-12-08\n## Merged today\n- #5 "Thing"\n');
  const daily = { ok: true, jobs: [
    { id: 'brief', name: 'Morning brief', time: '07:30', date: '2026-12-09', state: 'late', ranAt: '2026-12-09 09:15', github: 'ok' },
    { id: 'summary', name: 'Evening summary', time: '22:00', date: '2026-12-08', state: 'failed', detail: 'vault-write: EBUSY' },
  ], missed: [{ id: 'brief', name: 'Morning brief', date: '2026-12-07' }] };
  const panel = P.renderKnows(doc, { ok: true, knows: knows.overview(), topics: topics.list(), daily }, handlers());
  const text = panel.textContent;
  assert(text.includes('Evening summary, 2026-12-08') && text.includes('#5 "Thing"'), 'yesterday\'s summary shows before 22:00');
  assert(text.includes('Morning brief 07:30, 2026-12-09: ran late (Mako was not running at its time) at 09:15.'), 'a late brief says so');
  assert(text.includes('Evening summary 22:00, 2026-12-08: failed (vault-write: EBUSY).'), 'a failed job names its reason');
  assert(text.includes('Morning brief missed (Mako was not running): 2026-12-07.'), 'missed days are listed');
  const sumSec = panel.all((n) => n.attrs['data-section'] === 'summary')[0];
  const heads = sumSec.all((n) => n.attrs.role === 'heading').map((n) => n.textContent);
  eq(heads, ['Evening summary, 2026-12-08', 'Merged today'], 'the summary\'s headings stay headings');
  // A note past the safety limit ends with how many lines were left out, and its link.
  const cut = P.renderKnows(doc, { ok: true, knows: Object.assign({}, knows.overview(), { summary: { state: 'ok', date: '2026-12-08', lines: ['a', 'b'], heads: [], more: 7, link: 'Mako/Summaries/2026-12-08.md' } }), topics: topics.list(), daily }, handlers());
  const more = cut.all((n) => n.attrs['data-knows-more'] === '7')[0];
  assert(!!more && more.textContent.includes('7 more lines, open the note'), 'a cut note says "N more lines, open the note"');
  assert(!!more && more.all((n) => n.attrs['data-link'] === 'Mako/Summaries/2026-12-08.md').length === 1, 'with the note\'s Open link');
  const none = P.renderKnows(doc, READ, handlers()).textContent;
  assert(none.includes('Brief and summary: state unknown (daily-notes-missing).'), 'no job state is named, never left out');
  eq(P.dailyLines({ ok: false, reason: 'vault-not-set', detail: 'no vault folder chosen yet' }), [{ text: 'Brief and summary: not running (vault-not-set: no vault folder chosen yet).', error: true }], 'a refused status is one error line');
  eq(P.dailyLines({ ok: true, jobs: [], missed: [] })[0].error, true, 'an empty job list is an error, not nothing');
  const r = P.dailyLines({ ok: true, jobs: [{ id: 'brief', name: 'Morning brief', time: '07:30', date: '2026-12-09', state: 'retrying', detail: 'network-error, try 1, next at 07:41' }, { id: 'summary', name: 'Evening summary', time: '22:00', date: '2026-12-08', state: 'strange' }], missed: [] });
  eq(r, [
    { text: 'Morning brief 07:30, 2026-12-09: GitHub could not be read, trying again (network-error, try 1, next at 07:41).', error: true },
    { text: 'Evening summary 22:00, 2026-12-08: state unknown.', error: true },
  ], 'a retry is shown as an error with its try count; an unknown state is an error too');
  fs.unlinkSync(path.join(VAULT, 'Mako', 'Summaries', '2026-12-08.md'));
  assert(P.renderKnows(doc, READ, handlers()).textContent.includes('No evening summary yet. It is written at 22:00.'), 'no summary is named');
}

process.stdout.write('knows-panel: the Composer\'s numbers (V14 "Metrics")\n');
{
  const metrics = { unread: false, head: ['Since 2026-12-08 22:00: 1 task, 2 lanes.', 'You stepped in at least 2 times.'], tasks: ['Task <b>a</b>: 45 min', 'Lane one of task <b>a</b>: tokens unknown'], gaps: ['Gap in the log, line 7'] };
  const numbers = (res) => P.renderKnows(doc, res, handlers()).all((n) => n.attrs['data-section'] === 'numbers')[0];
  const s = numbers({ ...READ, metrics });
  assert(!!s && s.textContent.includes('You stepped in at least 2 times.') && s.textContent.includes('Gap in the log, line 7'), 'the totals and a gap in the log are shown');
  const fold = s.all((n) => n.tagName === 'DETAILS')[0];
  assert(!!fold && fold.children[0].tagName === 'SUMMARY' && fold.children[0].textContent === 'Each task and lane', 'the tasks fold away under one line');
  assert(fold.textContent.includes('Task <b>a</b>: 45 min') && fold.textContent.includes('tokens unknown') && !fold.textContent.includes('stepped in'), 'with each task and lane, as text only');
  assert(!fold.textContent.includes('Gap in the log'), 'a gap is never hidden in the fold');
  const order = P.renderKnows(doc, { ...READ, metrics }, handlers()).all((n) => n.tagName === 'SECTION').map((n) => n.getAttribute('data-section'));
  eq(order, ['brief', 'summary', 'numbers', 'decisions', 'sessions', 'unsure', 'topics', 'search'], 'they stand after the evening summary');
  const quiet = numbers({ ...READ, metrics: { unread: false, head: ['No lane ran since 2026-12-08 22:00.'], tasks: [], gaps: [] } });
  assert(quiet.textContent.includes('No lane ran since') && !quiet.all((n) => n.tagName === 'DETAILS').length, 'no lane: one line and nothing to fold');
  const bad = numbers({ ...READ, metrics: { unread: true, head: ['Unavailable (the event log could not be read).'], tasks: [], gaps: [] } });
  assert(bad.all((n) => /mk-shark-error/.test(n.className) && n.textContent.startsWith('Unavailable')).length === 1, 'unread numbers are an error line');
  const noVault = numbers({ ok: false, reason: 'vault-not-set', path: '', detail: '', metrics });
  assert(!!noVault && noVault.textContent.includes('You stepped in'), 'a missing vault doesn\'t hide them');
  assert(numbers({ ...READ, metrics: { head: 'x' } }).textContent.includes('Unavailable'), 'a wrong shape is unavailable, never blank');
}

process.stdout.write('knows-panel: search finds a planted note; the topic box by phrase\n');
{
  put('Notes/Planted.md', 'the narwhal index\n');
  const hd = handlers();
  const panel = P.renderKnows(doc, READ, hd);
  const form = panel.all((n) => n.tagName === 'FORM' && n.getAttribute('role') === 'search')[0];
  const input = form.all((n) => n.tagName === 'INPUT')[0];
  input.value = 'narwhal';
  form.fire('submit', code('submit'));
  eq(hd.calls, [], 'a submit from code searches nothing');
  form.fire('submit', blue('click'));
  eq(hd.calls, [], '#779: a trusted event that is not a submit searches nothing');
  form.fire('submit', blue('submit'));
  const results = panel.all((n) => n.className === 'mk-knows-results-host')[0];
  assert(results.textContent.includes('Notes/Planted: the narwhal index'), 'the planted note is found and shown');
  input.value = 'q';
  form.fire('submit', blue('submit'));
  assert(results.textContent.includes('Type at least 2 characters.'), 'a short query says so');
  const tForm = panel.all((n) => n.tagName === 'FORM' && n.className === 'mk-topic-phrase')[0];
  const tInput = tForm.all((n) => n.tagName === 'INPUT')[0];
  const note = tForm.all((n) => n.className === 'mk-meta mk-topic-note')[0];
  tInput.value = 'new topic: Narwhal index';
  tForm.fire('submit', code('submit'));
  eq(hd.calls.filter((c) => c[0] === 'phrase'), [], 'a phrase submitted by code does nothing');
  tForm.fire('submit', blue('click'));
  eq(hd.calls.filter((c) => c[0] === 'phrase'), [], '#779: a trusted event that is not a submit sends no phrase');
  tForm.fire('submit', blue('submit'));
  eq([note.textContent, tInput.value], ['New topic "Narwhal index".', ''], '"new topic" works, and the box clears');
  tInput.value = 'new topic: Narwhal index';
  tForm.fire('submit', blue('submit'));
  eq(note.textContent, 'That topic is already open. (Narwhal index)', 'a refusal is shown in words, naming the topic');
  tInput.value = 'close topic narwhal index';
  tForm.fire('submit', blue('submit'));
  eq(note.textContent, 'Closed "Narwhal index".', '"close topic" works');
  tInput.value = 'hello';
  tForm.fire('submit', blue('submit'));
  eq(note.textContent, 'Type "new topic: <name>" or "close topic <name>".', 'other text gets the phrase help');
}

process.stdout.write('knows-panel: issue #743, a project folder not written yet or unreadable is said in words\n');
{
  const base = READ.knows;
  eq(base.project, { name: 'AgentCommandCenter', state: 'ok', detail: '' }, 'the fixture reads the default project folder');
  const okPanel = P.renderKnows(doc, READ, handlers());
  eq(okPanel.all((n) => n.getAttribute && n.getAttribute('data-knows-project')).length, 0, 'a readable project folder adds no note');
  const noneRead = { ...READ, knows: { ...base, project: { name: 'Mako', state: 'none', detail: '' }, decisions: [], sessions: [] } };
  const none = P.renderKnows(doc, noneRead, handlers());
  const notes = none.all((n) => n.getAttribute && n.getAttribute('data-knows-project') === 'none');
  eq(notes.map((n) => n.textContent), ['No vault notes yet for Mako.', 'No vault notes yet for Mako.'], 'a folder not written yet: said in decisions and in session notes');
  const errRead = { ...READ, knows: { ...base, project: { name: '', state: 'error', detail: 'vault-memory.json: not valid JSON' }, decisions: [], sessions: [] } };
  const err = P.renderKnows(doc, errRead, handlers());
  const errs = err.all((n) => n.getAttribute && n.getAttribute('data-knows-project') === 'error');
  eq(errs.length, 2, 'an unreadable project: an error in both sections');
  assert(errs[0].textContent === "This project's vault notes can't be read (vault-memory.json: not valid JSON).", 'with the reason');
  assert(/mk-shark-error/.test(errs[0].className || errs[0].getAttribute('class') || ''), 'shown as an error');
  const linkRead = { ...READ, knows: { ...base, project: { name: 'Mako', state: 'error', detail: 'a link, not followed' }, decisions: [], sessions: [] } };
  const linkErrs = P.renderKnows(doc, linkRead, handlers()).all((n) => n.getAttribute && n.getAttribute('data-knows-project') === 'error');
  eq(linkErrs.map((n) => n.textContent), ["The vault notes for Mako can't be read (a link, not followed).", "The vault notes for Mako can't be read (a link, not followed)."], 'a named project that can\'t be read: its name and the reason');
}

process.stdout.write('knows-panel: a refused vault is named, never an empty panel\n');
{
  const hd = handlers();
  const missing = createVaultKnows({ fs, now: () => new Date(), getVaultDir: () => path.join(TMP, 'gone'), isWin: false }).overview();
  const panel = P.renderKnows(doc, missing, hd);
  const box = panel.all((n) => n.getAttribute && n.getAttribute('data-knows') === 'refused')[0];
  assert(!!box, 'the refusal box is drawn');
  assert(box.textContent.includes('Vault not readable.'), '"Vault not readable"');
  assert(box.textContent.includes(`Folder: ${path.join(TMP, 'gone')}`), 'with the path');
  assert(box.textContent.includes('Reason: ENOENT'), 'and the reason');
  eq(panel.all((n) => n.tagName === 'SECTION').length, 0, 'no empty sections pretend the vault is empty');
  const choose = box.all((n) => n.textContent === 'Choose vault folder')[0];
  choose.fire('click', code('click'));
  eq(hd.calls, [], 'choose-vault from code does nothing');
  choose.fire('click', blue('mousedown'));
  eq(hd.calls, [], '#779: a trusted event that is not a click chooses no vault');
  choose.fire('click', blue('click'));
  eq(hd.calls, [['choose']], "Blue's click opens the folder picker");
  const notSet = P.renderKnows(doc, { ok: false, reason: 'vault-not-set', path: '', detail: 'no vault folder chosen yet' }, hd);
  assert(notSet.textContent.includes('No vault folder is chosen yet.'), 'not chosen yet says so');
  const odd = P.renderKnows(doc, null, hd);
  assert(odd.textContent.includes('Mako hit an error reading the vault.'), 'no result at all is still named');
  const t = P.renderTopics(doc, { ok: false, reason: 'topic-folder-refused', detail: 'Topics is a link or not a folder' }, hd);
  assert(t.textContent.includes("Topics can't be read") && t.textContent.includes('Topics is a link or not a folder'), 'a refused Topics list is named');
  const probs = P.renderTopics(doc, { ok: true, topics: [], problems: [{ file: 'Mako/Topics/x.md', detail: 'no mako-topic field' }] }, hd);
  assert(probs.textContent.includes("Couldn't read Mako/Topics/x.md: no mako-topic field"), 'a bad topic note is named');
}

process.stdout.write('knows-panel: a topic\'s sessions show their state after a restart\n');
{
  const hd = handlers();
  const S = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
  const base = { slug: 'otter', name: 'Otter', state: 'working', repo: '', next: '', holder: 'mako', sessions: [S(1), S(2), S(3), S(4), S(5)], link: 'Mako/Topics/otter.md' };
  const sessions = [
    { session_id: S(1), state: 'resumed', pane_id: 'p1', lane_id: 'A-1' },
    { session_id: S(2), state: 'waiting_on_you', pane_id: null, lane_id: 'A-2' },
    { session_id: S(3), state: 'pane_gone', pane_id: 'p3', lane_id: null },
    { session_id: S(4), state: 'not_in_ledger', pane_id: null, lane_id: null },
    { session_id: S(5), state: '<img src=x onerror=1>', pane_id: null, lane_id: null },
  ];
  const t = P.renderTopics(doc, { ok: true, topics: [{ ...base, ledger: { ok: true, sessions } }], problems: [] }, hd);
  const rows = t.all((n) => n.getAttribute('data-session-state') !== null);
  eq(rows.map((r) => r.getAttribute('data-session-state')), ['resumed', 'waiting_on_you', 'pane_gone', 'not_in_ledger', '<img src=x onerror=1>'], 'one line per session, in the topic\'s order');
  eq(rows[0].textContent, "Session 11111111… (lane A-1, pane p1), at Mako's start-up: running again", 'a resumed session names its lane and pane');
  eq(rows[1].textContent, "Session 22222222… (lane A-2), at Mako's start-up: waiting on you", 'a session waiting on Blue says so');
  eq(rows[2].textContent, "Session 33333333… (pane p3), at Mako's start-up: pane gone", 'a lost pane says so');
  assert(rows[3].textContent.endsWith('not on the restart card (it was not running when Mako last stopped)'), 'a session the card doesn\'t hold is named, not hidden');
  assert(rows[4].textContent.includes('unknown state (<img src=x onerror=1>)') && rows[4].children.length === 0, 'an unknown state is shown as text, never as HTML');
  const topicLine = t.all((n) => n.getAttribute('data-topic') === 'otter')[0];
  assert(topicLine && topicLine.all((n) => n.getAttribute('data-session-state') !== null).length === 5, 'the sessions sit under their own topic');
  const refused = P.renderTopics(doc, { ok: true, topics: [{ ...base, ledger: { ok: false, reason: 'the event log is not open' } }], problems: [] }, hd);
  const r = refused.all((n) => n.getAttribute('data-ledger') === 'refused');
  assert(r.length === 1 && r[0].textContent === "Its sessions' state after a restart can't be read: the event log is not open", 'an unreadable restart record is named on the topic');
  assert(refused.all((n) => n.getAttribute('data-session-state') !== null).length === 0, 'and no session is shown as "not on the card" then');
  const damaged = P.renderTopics(doc, { ok: true, topics: [{ ...base, ledger: { ok: true, problems: 2, sessions: sessions.slice(2, 4) } }], problems: [] }, hd);
  const dl = damaged.all((n) => n.getAttribute('data-ledger') === 'problems');
  assert(dl.length === 1 && dl[0].textContent.includes('has 2 damaged lines (see the recovery card)'), 'a restart record with damaged lines says so on the topic');
  const dRows = damaged.all((n) => n.getAttribute('data-session-state') === 'not_in_ledger');
  assert(dRows.length === 1 && dRows[0].textContent.endsWith('not on the restart card (it may have been on a damaged line)') && !dRows[0].textContent.includes('was not running'), 'then a missing session is never stated as "was not running"');
  const many = Array.from({ length: 21 }, (_, i) => ({ session_id: S(i % 10), state: 'pane_gone', pane_id: null, lane_id: null }));
  const capped = P.renderTopics(doc, { ok: true, topics: [{ ...base, ledger: { ok: true, sessions: many } }], problems: [] }, hd);
  eq(capped.all((n) => n.getAttribute('data-session-state') !== null).length, 20, 'at most 20 session lines (the topic\'s own cap)');
  const plain = P.renderTopics(doc, { ok: true, topics: [{ ...base, sessions: [] }], problems: [] }, hd);
  assert(plain.all((n) => n.getAttribute('data-session-state') !== null || n.getAttribute('data-ledger') !== null).length === 0, 'a topic with no sessions shows no session lines');
}

process.stdout.write('knows-panel: a failed Open or folder choice is written where Blue clicked\n');
{
  const answers = [];
  const hd = {
    onOpen: (link, e, done) => done(answers.shift()),
    onChooseVault: (e, done) => done(answers.shift()),
  };
  const panel = P.renderKnows(doc, READ, hd);
  const btn = panel.all((n) => n.getAttribute && n.getAttribute('data-link') === 'Mako/Topics/brain-tab.md')[0];
  const holder = (el) => panel.all((n) => Array.isArray(n.children) && n.children.includes(el))[0];
  const fail = holder(btn).all((n) => n.className === 'mk-meta mk-shark-error mk-knows-open-note')[0];
  answers.push({ ok: false, reason: 'open-failed', detail: 'no app handles obsidian:' });
  btn.fire('click', blue('click'));
  assert(fail.textContent.startsWith('Did not open:') && fail.textContent.includes('(no app handles obsidian:)'), 'a failed open is written on its line, with the reason');
  answers.push({ ok: true });
  btn.fire('click', blue('click'));
  eq(fail.textContent, '', 'and cleared once an open works');
  const change = panel.all((n) => n.textContent === 'Change vault folder' && n.tagName === 'BUTTON')[0];
  const cnote = holder(change).all((n) => n.className === 'mk-meta mk-shark-error mk-knows-choose-note')[0];
  answers.push({ ok: false, reason: 'settings-write-failed', detail: 'Cannot save settings.json.' });
  change.fire('click', blue('click'));
  assert(cnote.textContent.startsWith('The vault folder was not saved:') && cnote.textContent.includes('Cannot save settings.json.'), 'a failed folder choice is written next to the button');
  answers.push({ ok: false, reason: 'cancelled' });
  change.fire('click', blue('click'));
  eq(cnote.textContent, '', 'a cancelled picker says nothing');
  const many = P.renderKnows(doc, Object.assign({}, READ, { knows: Object.assign({}, READ.knows, { problems: Array.from({ length: 12 }, (_, i) => ({ file: `f${i}.md`, detail: 'EACCES' })), moreProblems: 3 }) }), hd);
  assert(many.textContent.includes('And 5 more files that couldn\'t be read.'), 'problems past those listed are counted, never hidden');
}

process.stdout.write('knows-panel: app.js wiring\n');
{
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert(/onShark: \(\) => knowsToggle\(\),/.test(app), 'the shark opens the panel');
  assert(/cc\.knowsOpen\(link\)/.test(app) && /cc\.knowsSearch\(query\)/.test(app) && /cc\.knowsChooseVault\(\)/.test(app) && /cc\.topicsPhrase\(text\)/.test(app), 'each action goes through its preload call');
  assert(/dlog\.renderRows\(document, dlog\.buildDispatchLog\(/.test(app), 'the control room draws the dispatch log from the event log');
  assert(/panel\.renderTopics\(document,/.test(app), 'and the Topics list');
  assert(/cc\.knowsTopics\(\)/.test(app) && !/controlDispatchRefresh[\s\S]{0,1500}cc\.knowsRead\(\)/.test(app.slice(app.indexOf('function controlDispatchRefresh'))), 'the control room\'s refresh reads Topics only, never the whole vault');
  assert(/if \(input && keep\.value\) input\.value = keep\.value;/.test(app) && /if \(input && keep\.focused\) input\.focus\(\);/.test(app), 'its redraw keeps a half-typed phrase and its focus');
  assert(/dlog\.buildDispatchLog\(Array\.isArray\(r\.records\) \? r\.records : \[\]\), r\)/.test(app), 'the dispatch log gets the read\'s unreadable and truncated counts');
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert(html.indexOf('<script src="knows-panel.js"></script>') > html.indexOf('<script src="brain-conversation.js"></script>') && html.indexOf('<script src="knows-panel.js"></script>') < html.indexOf('<script src="app.js"></script>'), 'knows-panel.js loads before app.js');
  assert(html.includes('<script src="dispatch-log.js"></script>') && html.includes('id="controlDispatchLog"') && html.includes('id="controlTopics"'), 'the control room has its two lists');
}

fs.rmSync(TMP, { recursive: true, force: true });
process.stdout.write(`\nknows-panel: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
