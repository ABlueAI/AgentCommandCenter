'use strict';
// S82: Topics belong to the project, not to a chat (docs/COMPOSER-V1.md "V13").
//
// One Topics list, in the control room and in "What Mako knows": name, repo, state (working, needs
// you, waiting, done), next step, who holds it, open sessions. It stays until Blue closes it.
// "new topic: ..." opens one and "close topic ..." ends it (parsePhrase). Each topic is one vault
// note, Mako/Topics/<slug>.md, with its state, next step and its panes' session IDs in front
// matter and Decisions, Next and Unsure sections below it. The index, Mako/Topics.md, lists every
// open topic and is rewritten on every change: the Composer reads it whenever its own pane starts,
// restarts or compacts (S80's launch reads it; builder's reading), so a new conversation picks up
// every open topic by itself. Nothing here belongs to the Composer pane, so replacing it closes no
// topic; after a PC restart the run ledger (S76's recovery card) brings the panes back, and
// withLedger() shows each session's true state from it.
//
// This is the only module that writes to the vault, and only to Mako/Topics/ and Mako/Topics.md:
//   * the folder chain Mako/Topics is refused if any part is a link or not a folder;
//   * each note is written to a temporary file and renamed over the old one, so a crash leaves the
//     old note or the new one, never half of one;
//   * a topic's file name is its slug (a-z, 0-9 and "-"), never text from a note or a pane;
//   * front-matter values are one line, cut to a fixed length, with control characters removed, so
//     a name can't add a field or a heading;
//   * a note that can't be read or parsed is named in `problems`, never dropped from the list.
//
// Dependencies are passed in (fs, path, now, openVault from vault-knows.js), so the tests run against
// a fixture vault and can simulate failing writes (topics.test.js).

const nodePath = require('path');
const { frontMatter, clean, localDate } = require('./vault-knows');
const { RepoName } = require('./contracts').schemas;

const TOPICS_DIR = 'Mako/Topics';
const INDEX_FILE = 'Mako/Topics.md';
const STATES = Object.freeze(['working', 'needs_you', 'waiting', 'done']);
const STATE_WORDS = Object.freeze({ working: 'working', needs_you: 'needs you', waiting: 'waiting', done: 'done' });
const MAX_NAME = 80;
const MAX_SLUG = 60;
const MAX_NEXT = 300;
const MAX_SESSIONS = 20;
const MAX_TOPICS = 500;
const SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOLDER_RE = /^[A-Za-z0-9 _.-]{1,40}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
// A project's name by the Composer's own rule, so a topic takes every project a lane can have.
const isRepo = (v) => RepoName.safeParse(v).success;

const REASON = Object.freeze({
  NOT_A_PHRASE: 'not-a-topic-phrase',
  NAME: 'topic-name-invalid',
  EXISTS: 'topic-exists',
  NOT_FOUND: 'topic-not-found',
  CLOSED: 'topic-already-closed',
  FIELD: 'topic-field-invalid',
  WRITE: 'topic-write-failed',
  FOLDER: 'topic-folder-refused',
  TOO_MANY: 'too-many-topics',
});

function slugOf(name) {
  return String(name).toLowerCase().normalize('NFKD').replace(/[^\x20-\x7e]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_SLUG).replace(/-+$/, '');
}

function cleanName(raw) {
  const name = clean(raw, MAX_NAME + 1).replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  if (!name || name.length > MAX_NAME) return null;
  if (!slugOf(name)) return null;
  return name;
}

// "new topic: Video Scout captions" / "close topic Video Scout captions". Typed or spoken; case and
// a trailing full stop don't matter. -> { action: 'new' | 'close', name } or null.
function parsePhrase(text) {
  if (typeof text !== 'string' || text.length > 400) return null;
  const t = text.trim().replace(/[.!]+$/, '');
  const m = /^(new|close)\s+(?:a\s+|the\s+)?topic\s*[:,–—-]?\s*(.+)$/i.exec(t);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  const name = cleanName(m[2]);
  if (!name) return { action: verb === 'close' ? 'close' : 'new', name: null };
  return { action: verb === 'close' ? 'close' : 'new', name };
}

function oneLine(v, max) {
  return clean(v == null ? '' : v, max).replace(/^-+$/, '');
}

// Free text (a name, the next step) as a YAML double-quoted scalar, so "Fix: login" or a value
// with a quote is still valid front matter for Obsidian. oneLine has already removed control
// characters, so JSON's escapes (\" and \\) are the YAML ones; vault-knows.js frontMatter decodes it.
function quoted(v, max) {
  return JSON.stringify(oneLine(v, max));
}

// `extra`: the lines of properties Blue added in Obsidian (extraFront), kept as he typed them.
function renderFront(t, extra = []) {
  return [
    '---',
    `mako-topic: ${t.slug}`,
    `name: ${quoted(t.name, MAX_NAME)}`,
    `repo: ${t.repo || ''}`,
    `state: ${t.state}`,
    `next: ${quoted(t.next, MAX_NEXT)}`,
    `holder: ${t.holder || ''}`,
    `opened: ${t.opened || ''}`,
    `closed: ${t.closed || ''}`,
    `sessions: ${(t.sessions || []).join(', ')}`,
    ...extra,
    '---',
  ].join('\n');
}

function newBody(t) {
  return [
    '',
    `# ${oneLine(t.name, MAX_NAME)}`,
    '',
    `Kept by Mako (S82). Blue ends it with "close topic ${oneLine(t.name, MAX_NAME)}".`,
    '',
    '## Decisions',
    '',
    '## Next',
    '',
    '## Unsure',
    '',
  ].join('\n');
}

// The front-matter lines that are not the app's own fields: Blue's properties (tags, a comment), with
// the indented or "- " lines that belong to them. One of the app's fields spread over several lines is
// `spread`, since only its first line is ever read. The keys read as vault-knows.js frontMatter reads them.
const OWN_FIELDS = new Set(['mako-topic', 'name', 'repo', 'state', 'next', 'holder', 'opened', 'closed', 'sessions']);
function extraFront(text) {
  const m = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const extra = [];
  let own = null;
  for (const line of m ? m[1].split(/\r?\n/) : []) {
    const key = /^([A-Za-z][\w-]*):/.exec(line);
    if (key) own = OWN_FIELDS.has(key[1]) ? key[1] : null;
    else if (own && /^(?:\s+\S|-\s)/.test(line)) return { extra, spread: own };
    else if (/^\S/.test(line) && !/^-\s/.test(line)) own = null;
    if (!own) extra.push(line);
  }
  return { extra, spread: null };
}

// Front matter -> a topic, or { problem } naming what is wrong.
function parseTopic(text, fileSlug) {
  const { fields, body } = frontMatter(text);
  if (!fields['mako-topic']) return { problem: 'no mako-topic field' };
  if (fields['mako-topic'] !== fileSlug) return { problem: 'mako-topic does not match the file name' };
  const { extra, spread } = extraFront(text);
  if (spread) return { problem: `"${spread}" is written over more than one line` };
  const state = STATES.includes(fields.state) ? fields.state : null;
  if (!state) return { problem: `unknown state "${clean(fields.state || '', 30)}"` };
  const sessions = String(fields.sessions || '').split(',').map((s) => s.trim()).filter(Boolean);
  const bad = sessions.find((s) => !SESSION_RE.test(s));
  if (bad) return { problem: 'a session ID is not a lower-case UUID' };
  if (sessions.length > MAX_SESSIONS) return { problem: `more than ${MAX_SESSIONS} sessions` };
  // A value typed by hand that Mako can't use is a problem to name: read as empty, it would be erased
  // from the note at the next save.
  const { repo = '', holder = '', opened = '', closed = '' } = fields;
  const typed = (v) => `"${clean(v, 60)}"`;
  if (repo && !isRepo(repo)) return { problem: `the repo ${typed(repo)} is not a project folder's name` };
  for (const [field, words, max] of [['name', 'name', MAX_NAME], ['next', 'next step', MAX_NEXT]]) {
    if (clean(fields[field] || '', Infinity).length > max) return { problem: `the ${words} is longer than ${max} characters` };
  }
  if (holder && !HOLDER_RE.test(holder)) return { problem: `the holder ${typed(holder)} is longer than 40 characters or has characters Mako does not use` };
  if (opened && !DAY_RE.test(opened)) return { problem: `the opened date ${typed(opened)} is not written like 2026-12-31` };
  if (closed && !DAY_RE.test(closed)) return { problem: `the closed date ${typed(closed)} is not written like 2026-12-31` };
  return {
    topic: {
      slug: fileSlug,
      name: clean(fields.name || fileSlug, MAX_NAME),
      repo,
      state,
      next: clean(fields.next || '', MAX_NEXT),
      holder,
      opened,
      closed,
      sessions,
      link: `${TOPICS_DIR}/${fileSlug}.md`,
    },
    body,
    extra,
  };
}

function renderIndex(topics, problems = []) {
  const open = topics.filter((t) => t.state !== 'done');
  const out = [
    '# Topics',
    '',
    'Written by Mako (S82) on every change; edits here are overwritten. Each topic is its own note in',
    'Mako/Topics/. The Composer reads this list whenever its pane starts, restarts or compacts.',
    '',
    '## Open',
    '',
  ];
  if (!open.length) out.push('None.');
  for (const t of open) {
    const parts = [`[[${TOPICS_DIR}/${t.slug}|${oneLine(t.name, MAX_NAME).replace(/[[\]|]/g, ' ')}]]`, STATE_WORDS[t.state]];
    if (t.repo) parts.push(t.repo);
    if (t.next) parts.push(`next: ${oneLine(t.next, MAX_NEXT)}`);
    if (t.holder) parts.push(`held by ${t.holder}`);
    if (t.sessions.length) parts.push(`${t.sessions.length} session${t.sessions.length === 1 ? '' : 's'}`);
    out.push(`- ${parts.join(' · ')}`);
  }
  // Named, so a topic whose note needs correcting is not taken for one that doesn't exist. What is
  // wrong with it stands in "What Mako knows".
  if (problems.length) {
    out.push('', '## Could not be read', '');
    for (const p of problems) out.push(`- ${oneLine(p.file, 200).replace(/[[\]|]/g, ' ')}`);
  }
  out.push('');
  return out.join('\n');
}

function createTopics(deps) {
  const d = deps || {};
  for (const name of ['fs', 'now', 'openVault']) {
    if (!d[name]) throw new Error(`topics: ${name} is required.`);
  }
  const fs = d.fs;
  const path = d.path || nodePath;
  let seq = 0;

  function abs(root, rel) { return path.join(root, ...rel.split('/')); }

  // Makes sure Mako/ and Mako/Topics/ are real folders inside the vault (creating them if missing).
  function topicsFolder(root, create) {
    let cur = root;
    for (const part of TOPICS_DIR.split('/')) {
      cur = path.join(cur, part);
      let st = null;
      try { st = fs.lstatSync(cur); } catch (e) {
        if (!e || e.code !== 'ENOENT') return { ok: false, reason: REASON.FOLDER, detail: `${part}: ${e && e.code ? e.code : 'unreadable'}` };
      }
      if (st && (st.isSymbolicLink() || !st.isDirectory())) return { ok: false, reason: REASON.FOLDER, detail: `${part} is a link or not a folder` };
      if (!st) {
        if (!create) return { ok: true, missing: true, dir: cur };
        try { fs.mkdirSync(cur); } catch (e) { return { ok: false, reason: REASON.WRITE, detail: `${part}: ${e && e.code ? e.code : 'mkdir failed'}` }; }
      }
    }
    return { ok: true, dir: cur };
  }

  function writeAtomic(file, text) {
    seq += 1;
    const tmp = `${file}.tmp-${process.pid}-${seq}`;
    try {
      fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(tmp, file);
      return { ok: true };
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* the temporary file may not exist; the refusal below names the write */ }
      return { ok: false, reason: REASON.WRITE, detail: e && e.code ? e.code : 'write failed' };
    }
  }

  // -> { ok: true, topics, problems } | vault or folder refusal
  function list() {
    const v = d.openVault();
    if (!v.ok) return v;
    const f = topicsFolder(v.root, false);
    if (!f.ok) return f;
    if (f.missing) return { ok: true, topics: [], problems: [] };
    let entries;
    try { entries = fs.readdirSync(f.dir, { withFileTypes: true }); } catch (e) {
      return { ok: false, reason: REASON.FOLDER, detail: e && e.code ? e.code : 'unreadable' };
    }
    const topics = [];
    const problems = [];
    for (const ent of entries) {
      if (!/\.md$/.test(ent.name) || ent.name.startsWith('.')) continue;
      const rel = `${TOPICS_DIR}/${ent.name}`;
      const slug = ent.name.slice(0, -3);
      if (ent.isSymbolicLink()) { problems.push({ file: rel, detail: 'a link, not followed' }); continue; }
      if (!ent.isFile()) continue;
      if (slugOf(slug) !== slug) { problems.push({ file: rel, detail: 'file name is not a topic slug' }); continue; }
      if (topics.length >= MAX_TOPICS) { problems.push({ file: TOPICS_DIR, detail: `more than ${MAX_TOPICS} topics; the rest are not listed` }); break; }
      let text;
      try { text = fs.readFileSync(path.join(f.dir, ent.name), 'utf8'); } catch (e) {
        problems.push({ file: rel, detail: e && e.code ? e.code : 'unreadable' });
        continue;
      }
      const p = parseTopic(text, slug);
      if (p.problem) { problems.push({ file: rel, detail: p.problem }); continue; }
      topics.push(p.topic);
    }
    // Open topics first, then by name; closed ones after.
    topics.sort((a, b) => ((a.state === 'done') - (b.state === 'done')) || a.name.localeCompare(b.name));
    return { ok: true, topics, problems };
  }

  function writeIndex(root, all) {
    return writeAtomic(abs(root, INDEX_FILE), renderIndex(all.topics, all.problems));
  }

  // Makes Mako/Topics.md match the notes again. A note can be saved while its index write fails (a
  // locked file); every later phrase or update repairs it here first, a refused one included (a
  // retried "close topic" is refused as already closed, but the index is fixed). -> { ok } or a refusal.
  function reconcileIndex(root) {
    const all = list();
    if (!all.ok) return all;
    const want = renderIndex(all.topics, all.problems);
    const file = abs(root, INDEX_FILE);
    let have = null;
    try {
      const st = fs.lstatSync(file);
      if (st.isFile()) have = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (!e || e.code !== 'ENOENT') have = null; // unreadable: written again below
    }
    if (have === want) return { ok: true, repaired: false };
    if (have === null && !all.topics.length && !all.problems.length) return { ok: true, repaired: false };
    const w = writeIndex(root, all);
    return w.ok ? { ok: true, repaired: true } : w;
  }

  function readOne(dir, slug) {
    const file = path.join(dir, `${slug}.md`);
    let st;
    try { st = fs.lstatSync(file); } catch (e) { return e && e.code === 'ENOENT' ? { missing: true } : { problem: e && e.code ? e.code : 'unreadable' }; }
    if (st.isSymbolicLink() || !st.isFile()) return { problem: 'a link or not a file' };
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { problem: e && e.code ? e.code : 'unreadable' }; }
    const p = parseTopic(text, slug);
    return p.problem ? { problem: p.problem } : { topic: p.topic, body: p.body, extra: p.extra, file };
  }

  // Writes one topic and the index. `body` is kept as it is (Decisions, Next, Unsure are the
  // Composer's and Blue's text), and so is `extra`; only the app's own fields are rewritten.
  function save(root, dir, topic, body, extra) {
    const w = writeAtomic(path.join(dir, `${topic.slug}.md`), `${renderFront(topic, extra)}\n${body}`);
    if (!w.ok) return w;
    const all = list();
    if (!all.ok) return all;
    const idx = writeIndex(root, all);
    if (!idx.ok) return { ok: false, reason: REASON.WRITE, detail: `the topic was saved; the index wasn't (${idx.detail})`, topic };
    return { ok: true, topic };
  }

  function prepare(create) {
    const v = d.openVault();
    if (!v.ok) return v;
    const f = topicsFolder(v.root, create);
    if (!f.ok) return f;
    let indexError = null;
    if (!f.missing) {
      const rec = reconcileIndex(v.root);
      if (!rec.ok) indexError = rec.detail || rec.reason;
    }
    return { ok: true, root: v.root, dir: f.dir, missing: !!f.missing, indexError };
  }
  // A refusal that leaves the files as they are still says when the index couldn't be repaired.
  const withIndexError = (p, detail) => (p.indexError ? `${detail}; the index could not be repaired (${p.indexError})` : detail);

  function create(rawName, opts) {
    const o = opts || {};
    const name = cleanName(rawName);
    if (!name) return { ok: false, reason: REASON.NAME, detail: `a name of 1 to ${MAX_NAME} characters with a letter or digit` };
    if (o.repo !== undefined && o.repo !== '' && !isRepo(o.repo)) return { ok: false, reason: REASON.FIELD, detail: 'repo' };
    const slug = slugOf(name);
    const p = prepare(true);
    if (!p.ok) return p;
    const existing = readOne(p.dir, slug);
    if (existing.problem) return { ok: false, reason: REASON.WRITE, detail: `Mako/Topics/${slug}.md: ${existing.problem}` };
    const today = localDate(d.now());
    if (existing.topic) {
      if (existing.topic.state !== 'done') return { ok: false, reason: REASON.EXISTS, detail: withIndexError(p, existing.topic.name) };
      // A closed topic with the same name opens again, with its notes and sessions kept.
      const reopened = { ...existing.topic, state: 'working', closed: '', repo: o.repo || existing.topic.repo };
      const r = save(p.root, p.dir, reopened, existing.body, existing.extra);
      return r.ok ? { ...r, reopened: true } : r;
    }
    const count = list();
    if (count.ok && count.topics.length >= MAX_TOPICS) return { ok: false, reason: REASON.TOO_MANY, detail: String(MAX_TOPICS) };
    const topic = { slug, name, repo: o.repo || '', state: 'working', next: '', holder: 'mako', opened: today, closed: '', sessions: [], link: `${TOPICS_DIR}/${slug}.md` };
    return save(p.root, p.dir, topic, newBody(topic));
  }

  function find(p, rawName) {
    const name = cleanName(rawName);
    if (!name) return { ok: false, reason: REASON.NAME, detail: `a name of 1 to ${MAX_NAME} characters with a letter or digit` };
    const one = readOne(p.dir, slugOf(name));
    if (one.missing) return { ok: false, reason: REASON.NOT_FOUND, detail: name };
    if (one.problem) return { ok: false, reason: REASON.WRITE, detail: `Mako/Topics/${slugOf(name)}.md: ${one.problem}` };
    return { ok: true, ...one };
  }

  function close(rawName) {
    const p = prepare(false);
    if (!p.ok) return p;
    if (p.missing) return { ok: false, reason: REASON.NOT_FOUND, detail: clean(rawName, MAX_NAME) };
    const f = find(p, rawName);
    if (!f.ok) return f;
    if (f.topic.state === 'done') return { ok: false, reason: REASON.CLOSED, detail: withIndexError(p, f.topic.name) };
    return save(p.root, p.dir, { ...f.topic, state: 'done', closed: localDate(d.now()) }, f.body, f.extra);
  }

  // Changes the app-owned fields: state, next, holder, repo, and the sessions list (add or remove
  // one session ID). Used by the Composer's dispatch path (S80) and by the ledger restore.
  function update(rawName, changes) {
    const c = changes || {};
    const p = prepare(false);
    if (!p.ok) return p;
    if (p.missing) return { ok: false, reason: REASON.NOT_FOUND, detail: clean(rawName, MAX_NAME) };
    const f = find(p, rawName);
    if (!f.ok) return f;
    const t = { ...f.topic, sessions: f.topic.sessions.slice() };
    if (c.state !== undefined) { if (!STATES.includes(c.state)) return { ok: false, reason: REASON.FIELD, detail: 'state' }; t.state = c.state; t.closed = c.state === 'done' ? (t.closed || localDate(d.now())) : ''; }
    if (c.next !== undefined) { if (typeof c.next !== 'string') return { ok: false, reason: REASON.FIELD, detail: 'next' }; t.next = clean(c.next, MAX_NEXT); }
    if (c.holder !== undefined) { if (!HOLDER_RE.test(c.holder)) return { ok: false, reason: REASON.FIELD, detail: 'holder' }; t.holder = c.holder; }
    if (c.repo !== undefined) { if (c.repo !== '' && !isRepo(c.repo)) return { ok: false, reason: REASON.FIELD, detail: 'repo' }; t.repo = c.repo; }
    if (c.addSession !== undefined) {
      if (!SESSION_RE.test(c.addSession)) return { ok: false, reason: REASON.FIELD, detail: 'session' };
      if (!t.sessions.includes(c.addSession)) {
        if (t.sessions.length >= MAX_SESSIONS) return { ok: false, reason: REASON.FIELD, detail: `at most ${MAX_SESSIONS} sessions` };
        t.sessions.push(c.addSession);
      }
    }
    if (c.removeSession !== undefined) t.sessions = t.sessions.filter((s) => s !== c.removeSession);
    return save(p.root, p.dir, t, f.body, f.extra);
  }

  // A typed or spoken phrase. -> the create/close result, or { ok: false, reason: not-a-topic-phrase }.
  function handlePhrase(text, opts) {
    const ph = parsePhrase(text);
    if (!ph) return { ok: false, reason: REASON.NOT_A_PHRASE };
    if (!ph.name) return { ok: false, reason: REASON.NAME, action: ph.action, detail: `a name of 1 to ${MAX_NAME} characters with a letter or digit` };
    const r = ph.action === 'new' ? create(ph.name, opts) : close(ph.name);
    return { ...r, action: ph.action };
  }

  return { list, create, close, update, handlePhrase };
}

// The run ledger's view of a topic's sessions: each session ID with its true state from S76's
// recovery card (resumed, waiting_on_you, pane_gone, not_started), or "not_in_ledger".
function withLedger(topic, cardTasks) {
  const bySession = new Map();
  for (const row of Array.isArray(cardTasks) ? cardTasks : []) {
    if (row && typeof row.session_id === 'string') bySession.set(row.session_id, row);
  }
  return topic.sessions.map((s) => {
    const row = bySession.get(s);
    return row ? { session_id: s, state: row.true_state, pane_id: row.pane_id || null, lane_id: row.lane_id || null } : { session_id: s, state: 'not_in_ledger', pane_id: null, lane_id: null };
  });
}

module.exports = {
  TOPICS_DIR, INDEX_FILE, STATES, STATE_WORDS, REASON, MAX_NAME, MAX_SESSIONS,
  createTopics, parsePhrase, slugOf, renderIndex, renderFront, parseTopic, withLedger, quoted,
};
