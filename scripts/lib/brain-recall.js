'use strict';
// S89: the recall test's runner (D-125's measured test; docs/BRAIN-FORMAT.md "The recall test").
// The same 20 questions answered before the pass by a plain search of the vault and after it from
// the brain; the pass ships only if the brain gives at least as many answers that are right and
// cite a source. Plain node, no packages. It returns question ids and counts, never a question or an
// answer, so a report built from it can't leak Blue's notes or chats.

const fs = require('fs');
const path = require('path');
const { listNotes, readNoteResult, frontMatter, readFact, factProblems, checkNote, splitLines } = require('./brain-format.js');

const QUESTION_COUNT = 20;

/** Read and check the questions file. Throws with a fixed message when it is wrong. */
function loadQuestions(file, opts) {
  const want = (opts && opts.count) || QUESTION_COUNT;
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`questions file unreadable (${(e && e.code) || 'not JSON'})`); }
  const qs = doc && Array.isArray(doc.questions) ? doc.questions : null;
  if (!qs) throw new Error('questions file has no "questions" list');
  if (qs.length !== want) throw new Error(`questions file has ${qs.length} questions, not ${want}`);
  const ids = new Set();
  return qs.map((q, i) => {
    if (!q || typeof q.id !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(q.id)) throw new Error(`question ${i + 1} has no plain id`);
    if (ids.has(q.id)) throw new Error(`question id ${q.id} is used twice`);
    ids.add(q.id);
    if (!Array.isArray(q.terms) || !q.terms.length || !q.terms.every((t) => typeof t === 'string' && t.trim())) throw new Error(`question ${q.id} has no search terms`);
    let expect, stale = null;
    if (typeof q.expect !== 'string' || !q.expect) throw new Error(`question ${q.id} has no usable "expect"`);
    try { expect = new RegExp(q.expect, 'i'); } catch { throw new Error(`question ${q.id} has no usable "expect"`); }
    if (q.stale !== undefined) {
      if (typeof q.stale !== 'string' || !q.stale) throw new Error(`question ${q.id} has an unusable "stale"`);
      try { stale = new RegExp(q.stale, 'i'); } catch { throw new Error(`question ${q.id} has an unusable "stale"`); }
    }
    return { id: q.id, terms: q.terms.map((t) => t.toLowerCase()), expect, stale };
  });
}

function hits(text, terms) {
  const t = text.toLowerCase();
  return terms.reduce((n, term) => n + (t.includes(term) ? 1 : 0), 0);
}

// The best candidate: most terms, then (for equal hits) the latest date, then the first found. Both
// sides break ties the same way, newest first, so neither is held down by file order.
function best(cands, terms) {
  let top = null;
  for (const c of cands) {
    const h = hits(c.text, terms);
    if (!h) continue;
    if (!top || h > top.h || (h === top.h && (c.date || '') > (top.c.date || ''))) top = { c, h };
  }
  return top ? top.c : null;
}

// A vault note's day, for the tie-break: a YYYY-MM-DD in its file name (daily notes), else its
// front matter's `date` or `created`, else none.
function noteDate(rel, lines) {
  const m = /(\d{4}-\d{2}-\d{2})/.exec(rel.split('/').pop());
  if (m) return m[1];
  const fm = frontMatter(lines);
  if (fm.ok) for (const k of ['date', 'created']) if (/^\d{4}-\d{2}-\d{2}/.test(fm.fields[k] || '')) return fm.fields[k].slice(0, 10);
  return null;
}

/**
 * The brain folder's place inside the vault, as a '/'-joined prefix ending in '/', or null when it
 * isn't inside it. Real paths on both sides, compared without case on Windows. A brain folder that is
 * the vault itself, or holds it, can't be left out of a plain search of it: that throws.
 */
function brainPrefix(vaultDir, brainDir, platform = process.platform) {
  if (!brainDir) return null;
  const real = (d) => fs.realpathSync.native(d);
  const fold = (p) => (platform === 'win32' ? p.toLowerCase() : p);
  const vault = fold(real(vaultDir)), brain = fold(real(brainDir));
  const rel = path.relative(vault, brain);
  if (rel === '') throw new Error('the brain folder is the vault itself');
  const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  if (outside) {
    const back = path.relative(brain, vault);
    if (back !== '..' && !back.startsWith(`..${path.sep}`) && !path.isAbsolute(back)) throw new Error('the vault is inside the brain folder');
    return null;
  }
  return `${rel.split(path.sep).join('/')}/`;
}

/**
 * Before the pass: every line of every note in the vault, its note as the source. Returns
 * { cands, read, skipped, leftOut }: skipped counts the notes that couldn't be read, so a short
 * baseline is never silent. With brainDir inside the vault (Blue's sorted notes live in his vault),
 * the pass's own notes there are left out and counted in leftOut, so the plain search never reads
 * the brain it is measured against (worker E's queue, 2026-12-24: "so the before and after scores
 * stay fair"); a loose note there (checkNote 'loose': Blue's own page, not the pass's) stays in, and
 * a note there that can't be read counts in skipped, not leftOut.
 */
function plainCandidates(vaultDir, brainDir = null) {
  const cands = [];
  let read = 0, skipped = 0, leftOut = 0;
  const prefix = brainPrefix(vaultDir, brainDir);
  for (const rel of listNotes(vaultDir)) {
    const r = readNoteResult(vaultDir, rel);
    const inBrain = prefix !== null && (process.platform === 'win32' ? rel.toLowerCase() : rel).startsWith(prefix);
    // A note that can't be read is skipped wherever it is, so a page of Blue's that the plain search
    // lost is never counted as a pass note left out on purpose (review run 1, MEDIUM).
    if (typeof r.text !== 'string') { skipped += 1; continue; }
    if (inBrain && checkNote(rel.slice(prefix.length), r.text, r.failure).status !== 'loose') { leftOut += 1; continue; }
    read += 1;
    const lines = splitLines(r.text);
    const date = noteDate(rel, lines);
    for (const line of lines) if (line.trim()) cands.push({ text: line, source: rel, date });
  }
  return { cands, read, skipped, leftOut };
}

/**
 * After the pass: every fact in a note the checker files (checkNote) that is true on `today`
 * (begun, not ended). Returns { cands, read, skipped }: skipped counts the brain notes the checker
 * doesn't file (unfiled, unreadable or with an incomplete fact), whose facts aren't used.
 */
function brainCandidates(brainDir, today) {
  const cands = [];
  let read = 0, skipped = 0;
  for (const rel of listNotes(brainDir)) {
    const r = readNoteResult(brainDir, rel);
    if (checkNote(rel, r.text, r.failure).status !== 'filed') { skipped += 1; continue; }
    read += 1;
    const lines = splitLines(r.text);
    const fm = frontMatter(lines);
    for (let i = fm.bodyStart; i < lines.length; i++) {
      const f = readFact(lines[i]);
      if (!f || factProblems(f).length) continue;
      if (f.fields.invalid_at && f.fields.invalid_at <= today) continue;
      if (f.fields.valid_at > today) continue; // not true yet on that day
      cands.push({ text: f.text, source: f.fields.source, date: f.fields.valid_at });
    }
  }
  return { cands, read, skipped };
}

function counts(q, answer) {
  return !!answer && typeof answer.text === 'string' && q.expect.test(answer.text)
    && !(q.stale && q.stale.test(answer.text)) && typeof answer.source === 'string' && answer.source.trim() !== '';
}

/** Answer every question from candidates; returns { id: { text, source } | null }. */
function answerAll(questions, cands) {
  const out = {};
  for (const q of questions) {
    const b = best(cands, q.terms);
    out[q.id] = b ? { text: b.text, source: b.source } : null;
  }
  return out;
}

/**
 * A checker for an answer's source: true when it is a URL, or a [[link]] or path to a note that
 * exists in one of `dirs`. The automatic answers and a session's answers go through the same one, so
 * a fact citing a note that doesn't exist is unsourced either way.
 */
function sourceChecker(dirs) {
  const notes = new Set(dirs.flatMap((d) => listNotes(d)).map((r) => r.toLowerCase()));
  const names = new Set([...notes].map((r) => r.split('/').pop().replace(/\.md$/, '')));
  return (s) => {
    if (typeof s !== 'string' || !s.trim()) return false;
    if (/^https?:\/\/\S+$/.test(s.trim())) return true;
    const link = /^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(s.trim());
    const p = (link ? link[1] : s.trim()).replace(/\\/g, '/').toLowerCase();
    return notes.has(p) || notes.has(`${p}.md`) || names.has(p.split('/').pop().replace(/\.md$/, ''));
  };
}

/** Blank every source in `answers` that `real` doesn't accept (the answer stays, unsourced). */
function checkSources(answers, real) {
  const out = {};
  for (const [id, a] of Object.entries(answers)) out[id] = a ? { text: a.text, source: real(a.source) ? a.source : '' } : null;
  return out;
}

/**
 * A session's own answers ({ "<id>": { answer, source } }), as { id: { text, source } }. Every key
 * must be a question id (a file keyed wrong would score 0 without a word). A source counts when it
 * is a URL, or a [[link]] or path to a note that exists in one of `dirs` (after the pass, the brain
 * or the vault: a fact's own source is a vault note).
 */
function loadAnswers(file, dirs, questions) {
  const label = path.basename(file);
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`answers file ${label} unreadable (${(e && e.code) || 'not JSON'})`); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`answers file ${label} is not an object of answers`);
  const ids = new Set(questions.map((q) => q.id));
  const unknown = Object.keys(doc).filter((k) => !ids.has(k));
  if (unknown.length) throw new Error(`answers file ${label} has ${unknown.length} key(s) that are not question ids`);
  const real = sourceChecker(dirs);
  const out = {};
  for (const [id, a] of Object.entries(doc)) {
    out[id] = a && typeof a.answer === 'string' ? { text: a.answer, source: real(a.source) ? a.source : '' } : null;
  }
  return out;
}

/**
 * Score before and after. Returns { before, after, total, verdict: 'pass' | 'fail', perQuestion:
 * [{ id, before, after }] }: ids and booleans only. A brain that gets nothing right fails, even
 * against a plain search that also got nothing.
 */
function compare(questions, beforeAnswers, afterAnswers) {
  const perQuestion = questions.map((q) => ({ id: q.id, before: counts(q, beforeAnswers[q.id]), after: counts(q, afterAnswers[q.id]) }));
  const before = perQuestion.filter((p) => p.before).length;
  const after = perQuestion.filter((p) => p.after).length;
  return { before, after, total: questions.length, verdict: after > 0 && after >= before ? 'pass' : 'fail', perQuestion };
}

const answered = (answers) => Object.values(answers).filter(Boolean).length;

/** The whole run. o: { questions, vault, brain, today, answersBefore?, answersAfter?, count? }. */
function run(o) {
  const questions = loadQuestions(o.questions, { count: o.count });
  for (const [name, dir] of [['vault', o.vault], ['brain', o.brain]]) {
    let st;
    try { st = fs.statSync(dir); } catch { throw new Error(`${name} folder can't be read`); }
    if (!st.isDirectory()) throw new Error(`${name} is not a folder`);
  }
  const today = o.today || new Date().toISOString().slice(0, 10);
  // Notes read and skipped on each side, and how many questions got an answer at all, so a short
  // count is never silent (the report gives counts, never a note).
  const notes = { before: null, after: null };
  let before, after;
  if (o.answersBefore) before = loadAnswers(o.answersBefore, [o.vault], questions);
  else { const p = plainCandidates(o.vault, o.brain); notes.before = { read: p.read, skipped: p.skipped, leftOut: p.leftOut }; before = checkSources(answerAll(questions, p.cands), sourceChecker([o.vault])); }
  if (o.answersAfter) after = loadAnswers(o.answersAfter, [o.brain, o.vault], questions);
  else { const b = brainCandidates(o.brain, today); notes.after = { read: b.read, skipped: b.skipped }; after = checkSources(answerAll(questions, b.cands), sourceChecker([o.brain, o.vault])); }
  return Object.assign(compare(questions, before, after), { notes, answered: { before: answered(before), after: answered(after) } });
}

module.exports = { QUESTION_COUNT, loadQuestions, brainPrefix, plainCandidates, brainCandidates, answerAll, sourceChecker, loadAnswers, compare, run };
