'use strict';
// S89: the recall test's runner (D-125's measured test; docs/BRAIN-FORMAT.md "The recall test").
// The same 20 questions answered before the pass by a plain search of the vault and after it from
// the brain; the pass ships only if the brain gives at least as many answers that are right and
// cite a source. Plain node, no packages. It returns question ids and counts, never a question or an
// answer, so a report built from it can't leak Blue's notes or chats.

const fs = require('fs');
const { listNotes, readNote, frontMatter, readFact, factProblems } = require('./brain-format.js');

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
    try { expect = new RegExp(q.expect, 'i'); } catch { throw new Error(`question ${q.id} has no usable "expect"`); }
    if (typeof q.expect !== 'string' || !q.expect) throw new Error(`question ${q.id} has no usable "expect"`);
    if (q.stale !== undefined) {
      try { stale = new RegExp(q.stale, 'i'); } catch { throw new Error(`question ${q.id} has an unusable "stale"`); }
    }
    return { id: q.id, terms: q.terms.map((t) => t.toLowerCase()), expect, stale };
  });
}

function hits(text, terms) {
  const t = text.toLowerCase();
  return terms.reduce((n, term) => n + (t.includes(term) ? 1 : 0), 0);
}

// The best candidate: most terms, then (for equal hits) the latest date, then the first found.
function best(cands, terms) {
  let top = null;
  for (const c of cands) {
    const h = hits(c.text, terms);
    if (!h) continue;
    if (!top || h > top.h || (h === top.h && (c.date || '') > (top.c.date || ''))) top = { c, h };
  }
  return top ? top.c : null;
}

/** Before the pass: every line of every note in the vault, its note as the source. */
function plainCandidates(vaultDir) {
  const out = [];
  for (const rel of listNotes(vaultDir)) {
    const text = readNote(vaultDir, rel);
    if (typeof text !== 'string') continue;
    for (const line of text.split(/\r?\n/)) if (line.trim()) out.push({ text: line, source: rel, date: null });
  }
  return out;
}

/** After the pass: every complete fact in the brain that is true on `today` (begun, not ended). */
function brainCandidates(brainDir, today) {
  const out = [];
  for (const rel of listNotes(brainDir)) {
    const text = readNote(brainDir, rel);
    if (typeof text !== 'string') continue;
    const lines = text.split(/\r?\n/);
    const fm = frontMatter(lines);
    if (!fm.ok || fm.fields.type !== 'brain-note' || fm.fields.unfiled !== undefined) continue;
    for (let i = fm.bodyStart; i < lines.length; i++) {
      const f = readFact(lines[i]);
      if (!f || factProblems(f).length) continue;
      if (f.fields.invalid_at && f.fields.invalid_at <= today) continue;
      if (f.fields.valid_at > today) continue; // not true yet on that day
      out.push({ text: f.text, source: f.fields.source, date: f.fields.valid_at });
    }
  }
  return out;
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
 * A session's own answers ({ "<id>": { answer, source } }), as { id: { text, source } }. A source
 * counts when it is a URL, a [[link]] or path to a note that exists in `dir`.
 */
function loadAnswers(file, dir) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`answers file unreadable (${(e && e.code) || 'not JSON'})`); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('answers file is not an object of answers');
  const notes = new Set(listNotes(dir).map((r) => r.toLowerCase()));
  const names = new Set([...notes].map((r) => r.split('/').pop().replace(/\.md$/, '')));
  const real = (s) => {
    if (typeof s !== 'string' || !s.trim()) return false;
    if (/^https?:\/\/\S+$/.test(s.trim())) return true;
    const link = /^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(s.trim());
    const p = (link ? link[1] : s.trim()).replace(/\\/g, '/').toLowerCase();
    return notes.has(p) || notes.has(`${p}.md`) || names.has(p.split('/').pop().replace(/\.md$/, ''));
  };
  const out = {};
  for (const [id, a] of Object.entries(doc)) {
    out[id] = a && typeof a.answer === 'string' ? { text: a.answer, source: real(a.source) ? a.source : '' } : null;
  }
  return out;
}

/**
 * Score before and after. Returns { before, after, total, verdict: 'pass' | 'fail', perQuestion:
 * [{ id, before, after }] }: ids and booleans only.
 */
function compare(questions, beforeAnswers, afterAnswers) {
  const perQuestion = questions.map((q) => ({ id: q.id, before: counts(q, beforeAnswers[q.id]), after: counts(q, afterAnswers[q.id]) }));
  const before = perQuestion.filter((p) => p.before).length;
  const after = perQuestion.filter((p) => p.after).length;
  return { before, after, total: questions.length, verdict: after >= before ? 'pass' : 'fail', perQuestion };
}

/** The whole run. o: { questions, vault, brain, today, answersBefore?, answersAfter?, count? }. */
function run(o) {
  const questions = loadQuestions(o.questions, { count: o.count });
  for (const [name, dir] of [['vault', o.vault], ['brain', o.brain]]) {
    let st;
    try { st = fs.statSync(dir); } catch { throw new Error(`${name} folder can't be read`); }
    if (!st.isDirectory()) throw new Error(`${name} is not a folder`);
  }
  const today = o.today || new Date().toISOString().slice(0, 10);
  const before = o.answersBefore ? loadAnswers(o.answersBefore, o.vault) : answerAll(questions, plainCandidates(o.vault));
  const after = o.answersAfter ? loadAnswers(o.answersAfter, o.brain) : answerAll(questions, brainCandidates(o.brain, today));
  return compare(questions, before, after);
}

module.exports = { QUESTION_COUNT, loadQuestions, plainCandidates, brainCandidates, answerAll, loadAnswers, compare, run };
