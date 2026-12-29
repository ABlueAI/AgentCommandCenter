'use strict';
// S89: the brain's note format (docs/BRAIN-FORMAT.md), read and checked. Plain node, no packages.
// It reads notes only: it never writes, moves or deletes one. What it returns about a note is its
// relative path, line numbers and fixed reason words, never the note's text, so a report built from
// it can't leak Blue's notes (S89: "the PR gives the counts read, filed and unfiled, no content").

const fs = require('fs');
const path = require('path');

const TRUST_TIERS = Object.freeze(['confirmed', 'notes', 'tool', 'untrusted']);
const UNFILED_REASONS = Object.freeze(['no-date', 'no-source', 'unreadable', 'no-topic', 'other']);
// Why a note couldn't be read, as fixed words: a read error, over the size limit, not UTF-8 text,
// or a link (a linked note is listed, never followed, so the brain folder can't reach outside itself).
const READ_FAILURES = Object.freeze(['unreadable', 'too-large', 'not-utf8', 'is-a-link']);
const TIERS = Object.freeze(['core', 'archive']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TOPIC = /^[A-Za-z0-9 ._-]{1,64}$/;
// A fact line's head. The text after it is cut by hand (factBody), not by a regex like
// `\s+(.+?)\s*$`, which takes quadratic time on a long run of spaces before a last character: a
// 1 MB note could hold the checker for minutes (S89 follow-up from #882's review run 5).
const FACT_HEAD = /^\s*-\s+\[fact\]/;
// What a regex `.` doesn't match: a fact's text and a field's value never hold one.
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const MAX_NOTE_BYTES = 1024 * 1024;

function isRealDate(s) {
  if (typeof s !== 'string' || !DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function unquote(v) {
  const s = v.trim();
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) return s.slice(1, -1);
  return s;
}

/**
 * The front matter of a note: the flat `key: value` lines between the opening and closing `---`.
 * Returns { ok: true, fields, bodyStart } (bodyStart: the 0-based line after the closing `---`), or
 * { ok: false, reason } with a fixed reason word.
 */
function frontMatter(lines) {
  if (!lines.length || lines[0].trim() !== '---') return { ok: false, reason: 'no-front-matter' };
  const fields = {};
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '---') return { ok: true, fields, bodyStart: i + 1 };
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/.exec(l);
    if (!m) continue; // a list item or a nested value: basic-memory keeps it; this format reads none
    fields[m[1]] = unquote(m[2]);
  }
  return { ok: false, reason: 'front-matter-not-closed' };
}

/**
 * Where the context starts: the `(` that matches the `)` ending `rest`, counting nested pairs, so a
 * source such as `[[Marina call (November)]]` stays inside it. -1 when `rest` doesn't end in `)` or
 * its parentheses don't balance. One pass from the end: linear time.
 */
function contextStart(rest) {
  if (!rest.endsWith(')')) return -1;
  let depth = 0;
  for (let i = rest.length - 1; i >= 0; i--) {
    const c = rest.charCodeAt(i);
    if (c === 41) depth += 1; // )
    else if (c === 40) { depth -= 1; if (depth === 0) return i; } // (
  }
  return -1;
}

/**
 * One `- [fact] text (key: value; key: value)` observation. The context is the parenthesis group
 * that ends the line (basic-memory's observation context); parentheses inside it, such as in a
 * source's note name or URL, are allowed when they pair up. Returns null for a line that isn't a
 * fact, else { text, fields }.
 */
/**
 * The text after `[fact]`, or null when the line isn't a fact: the same fact the regex
 * `^\s*-\s+\[fact\]\s+(.+?)\s*$` found (its group, trimmed), in linear time. One or more white-space
 * characters must follow `[fact]`; the text is what is left, trimmed, and holds no line break. A
 * tail of white space only is a fact with no text when the old regex took one of its characters
 * as the text (at least two, the second or a later one not a line break), else not a fact.
 */
function factBody(line) {
  const m = FACT_HEAD.exec(line);
  if (!m) return null;
  const tail = line.slice(m[0].length);
  if (!/^\s/.test(tail)) return null;
  const body = tail.trim();
  if (body) return LINE_BREAK.test(body) ? null : body;
  return /[^\n\r\u2028\u2029]/.test(tail.slice(1)) ? '' : null;
}

/** One `key: value` part of a fact's context, or null: as `^\s*([a-z_]+)\s*:\s*(.*?)\s*$`, in linear time. */
function contextField(part) {
  const m = /^\s*([a-z_]+)\s*:/.exec(part);
  if (!m) return null;
  const value = part.slice(m[0].length).trim();
  return LINE_BREAK.test(value) ? null : [m[1], value];
}

function readFact(line) {
  const rest = factBody(line);
  if (rest === null) return null;
  const fields = {};
  const start = contextStart(rest);
  if (start >= 0) {
    for (const part of rest.slice(start + 1, -1).split(';')) {
      const kv = contextField(part);
      if (kv) fields[kv[0]] = kv[1];
    }
  }
  const text = (start >= 0 ? rest.slice(0, start) : rest).trim();
  return { text, fields };
}

/** What is wrong with one fact, as fixed words (empty when it is complete). */
function factProblems(f) {
  const p = [];
  if (!f.text) p.push('no-text');
  if (!f.fields.source) p.push('no-source');
  if (!isRealDate(f.fields.valid_at)) p.push(f.fields.valid_at ? 'bad-date' : 'no-date');
  if (f.fields.invalid_at) {
    if (!isRealDate(f.fields.invalid_at)) p.push('bad-end-date');
    else if (isRealDate(f.fields.valid_at) && f.fields.invalid_at < f.fields.valid_at) p.push('ends-before-it-starts');
  }
  if (!TRUST_TIERS.includes(f.fields.trust)) p.push(f.fields.trust ? 'bad-trust' : 'no-trust');
  return p;
}

/** Where a note sits: { area: 'core' | 'archive' | 'unfiled' | 'other', topic }. rel uses '/'. */
function placeOf(rel) {
  const parts = rel.split('/');
  if (parts[0] === 'Core' && parts.length === 2) return { area: 'core', topic: null };
  if (parts[0] === 'Archive' && parts.length === 3) return { area: 'archive', topic: parts[1] };
  if (parts[0] === 'Unfiled' && parts.length === 2) return { area: 'unfiled', topic: null };
  return { area: 'other', topic: null };
}

/**
 * Splits note text into lines, dropping every carriage return before each line end (CRLF, or a
 * stray CR left by a double conversion). Linear time: a regex such as /\r*\n/ backtracks over a
 * long run of CRs with no LF after it, and a 1 MB note of them stalled the checker for minutes.
 */
function splitLines(text) {
  return text.replace(/^\uFEFF/, '').split('\n').map((l) => {
    let end = l.length;
    while (end > 0 && l.charCodeAt(end - 1) === 13) end -= 1;
    return end === l.length ? l : l.slice(0, end);
  });
}

/**
 * Check one note. rel: its path inside the brain folder, with '/'. text: its content, or null when
 * it couldn't be read (readFailure: why, one of READ_FAILURES). Returns { rel, status: 'filed' |
 * 'unfiled' | 'loose', reason, facts, factProblems: [{ line, problems }], bytes, tier }. Nothing of the note's text is in the result.
 * 'loose' (worker E's queue, 2026-12-24: "the checker must cope with loose notes that already sit
 * in that folder"): a readable note that is not a brain note (no front matter, front matter left
 * open, or another `type`) and sits outside Core/, Archive/ and Unfiled/, such as a page Blue kept in
 * the brain folder before any pass. It is Blue's own, not the pass's: listed and counted apart, never
 * unfiled. A note that isn't a brain note inside the three folders the pass owns stays unfiled.
 */
function checkNote(rel, text, readFailure) {
  const out = { rel, status: 'unfiled', reason: null, facts: 0, factProblems: [], bytes: 0, tier: null };
  if (typeof text !== 'string') { out.reason = READ_FAILURES.includes(readFailure) ? readFailure : 'unreadable'; return out; }
  out.bytes = Buffer.byteLength(text, 'utf8');
  const lines = splitLines(text);
  const fm = frontMatter(lines);
  const place = placeOf(rel);
  // Loose is decided by the top folder alone: a page anywhere under Core/, Archive/ or Unfiled/, at
  // any depth (Archive/x.md, Core/sub/x.md), is the pass's and stays unfiled (review run 1, HIGH).
  const passOwned = ['Core', 'Archive', 'Unfiled'].includes(rel.split('/')[0]);
  const loose = (reason) => { out.reason = reason; if (!passOwned) out.status = 'loose'; return out; };
  if (!fm.ok) return loose(fm.reason);
  const f = fm.fields;
  if (f.type !== 'brain-note') return loose('not-a-brain-note');
  if (f.unfiled !== undefined) {
    // The pass's own "unfiled: <reason>" note: listed, never dropped. Only in Unfiled/.
    out.reason = place.area !== 'unfiled' ? 'wrong-folder' : (UNFILED_REASONS.includes(f.unfiled) ? f.unfiled : 'other');
    return out;
  }
  if (place.area === 'unfiled') { out.reason = 'other'; return out; }
  out.tier = TIERS.includes(f.tier) ? f.tier : null;
  if (!out.tier) { out.reason = 'no-tier'; return out; }
  // Core and archive never mix: a note's tier and its folder must agree.
  if ((out.tier === 'core') !== (place.area === 'core') || place.area === 'other') { out.reason = 'wrong-folder'; return out; }
  if (out.tier === 'archive') {
    if (!f.topic || !TOPIC.test(f.topic)) { out.reason = 'no-topic'; return out; }
    if (f.topic !== place.topic) { out.reason = 'wrong-folder'; return out; }
  }
  for (let i = fm.bodyStart; i < lines.length; i++) {
    const fact = readFact(lines[i]);
    if (!fact) continue;
    out.facts += 1;
    const p = factProblems(fact);
    if (p.length) out.factProblems.push({ line: i + 1, problems: p });
  }
  if (out.facts === 0) { out.reason = 'no-facts'; return out; }
  if (out.factProblems.length) { out.reason = 'incomplete-facts'; return out; }
  out.status = 'filed';
  return out;
}

/**
 * Every .md file under dir, as '/'-joined relative paths, sorted. Files and folders whose name starts
 * with '.' (Obsidian's own `.obsidian/`, `.trash/`) are skipped. A link named *.md is listed (and
 * read as `is-a-link`); a linked folder is not walked.
 */
function listNotes(dir) {
  const found = [];
  (function walk(abs, rel) {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(abs, e.name), r);
      else if ((e.isFile() || e.isSymbolicLink()) && e.name.toLowerCase().endsWith('.md')) found.push(r);
    }
  })(dir, '');
  return found.sort();
}

/** Read one note: { text } or { text: null, failure } with failure one of READ_FAILURES. */
function readNoteResult(dir, rel) {
  let st;
  const abs = path.join(dir, ...rel.split('/'));
  try { st = fs.lstatSync(abs); } catch { return { text: null, failure: 'unreadable' }; }
  if (st.isSymbolicLink()) return { text: null, failure: 'is-a-link' };
  if (st.size > MAX_NOTE_BYTES) return { text: null, failure: 'too-large' };
  let text;
  try { text = fs.readFileSync(abs).toString('utf8'); } catch { return { text: null, failure: 'unreadable' }; }
  // A file that isn't UTF-8 text decodes with replacement characters.
  if (text.includes('\uFFFD')) return { text: null, failure: 'not-utf8' };
  return { text };
}

/** The note's text, or null when it can't be read (readNoteResult says why). */
function readNote(dir, rel) {
  return readNoteResult(dir, rel).text;
}

/**
 * Check a whole brain folder. Returns { read, filed, unfiled, loose, facts, incompleteFacts, coreBytes,
 * notes: [checkNote results] }. Throws when the folder itself can't be read.
 */
function checkBrain(dir) {
  const st = fs.statSync(dir);
  if (!st.isDirectory()) throw new Error('not a folder');
  const notes = listNotes(dir).map((rel) => { const r = readNoteResult(dir, rel); return checkNote(rel, r.text, r.failure); });
  const sum = (fn) => notes.reduce((n, x) => n + fn(x), 0);
  return {
    read: notes.length,
    filed: sum((n) => (n.status === 'filed' ? 1 : 0)),
    unfiled: sum((n) => (n.status === 'unfiled' ? 1 : 0)),
    loose: sum((n) => (n.status === 'loose' ? 1 : 0)),
    facts: sum((n) => n.facts),
    incompleteFacts: sum((n) => n.factProblems.length),
    coreBytes: sum((n) => (n.tier === 'core' && n.status === 'filed' ? n.bytes : 0)),
    notes,
  };
}

module.exports = {
  splitLines,
  TRUST_TIERS, UNFILED_REASONS, READ_FAILURES, TIERS, MAX_NOTE_BYTES, isRealDate, frontMatter,
  readFact, factBody, contextField, factProblems, placeOf, checkNote, listNotes, readNote, readNoteResult, checkBrain,
};
