'use strict';
// S89: is every vault note of the window accounted for in the brain? "Every note from the last 3
// months is filed under a topic in the new format, or listed as 'unfiled: <reason>' (a note it
// can't date or source is never dropped)" (docs/PLAN-1.1.md, S89's "Done when"). The checker
// (brain-format.js) reads only the brain folder, so a note the pass left out entirely would not show
// there. This compares the vault with the brain and names each vault note nothing in the brain
// points back to. It returns paths and counts only, never a note's text.
//
// A vault note is accounted for when a fact in any brain note cites it as its source (`[[name]]`,
// `[[folder/name]]`, or the path itself), or an Unfiled note names it in `original:`
// (docs/BRAIN-FORMAT.md). A bare name shared by two vault notes points to neither: only the path
// counts then, so one note can't hide another's absence.

const fs = require('fs');
const F = require('./brain-format.js');

const NAME_DATE = /^(\d{4}-\d{2}-\d{2})/;

/** YYYY-MM-DD minus n calendar months, the day clamped to the shorter month's end (UTC). */
function monthsBefore(day, n) {
  if (!F.isRealDate(day)) throw new Error(`not a date: ${day}`);
  const [y, m, d] = day.split('-').map(Number);
  const total = y * 12 + (m - 1) - n;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The day a vault note is from: its file name's leading date, else its front matter's `date` or `created`; null when it has none. */
function noteDay(rel, text) {
  const base = rel.split('/').pop();
  const m = NAME_DATE.exec(base);
  if (m && F.isRealDate(m[1])) return m[1];
  if (typeof text !== 'string') return null;
  const fm = F.frontMatter(F.splitLines(text));
  if (!fm.ok) return null;
  for (const k of ['date', 'created']) {
    const v = (fm.fields[k] || '').slice(0, 10);
    if (F.isRealDate(v)) return v;
  }
  return null;
}

/** A source or `original:` value as the keys it may name: `[[a/b|alias]]` -> 'a/b'; a path keeps its folders; `.md` and a leading `./` dropped; '\' read as '/'. */
function targetKey(raw) {
  let s = String(raw || '').trim();
  const link = /^\[\[([^\]]+)\]\]$/.exec(s);
  if (link) s = link[1].split('|')[0].split('#')[0];
  s = s.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (s.toLowerCase().endsWith('.md')) s = s.slice(0, -3);
  return s;
}

/** Every key the brain points back to: fact sources in every note it can read, and Unfiled notes' `original:`. */
function brainTargets(brainDir) {
  const keys = new Set();
  for (const rel of F.listNotes(brainDir)) {
    const text = F.readNote(brainDir, rel);
    if (typeof text !== 'string') continue;
    const lines = F.splitLines(text);
    const fm = F.frontMatter(lines);
    if (fm.ok && fm.fields.original && F.placeOf(rel).area === 'unfiled') keys.add(targetKey(fm.fields.original));
    for (const line of lines) {
      const fact = F.readFact(line);
      if (!fact || !fact.fields.source) continue;
      // A fact may name more than one source, split by commas outside a link.
      for (const part of fact.fields.source.split(/,(?![^[]*\]\])/)) {
        const k = targetKey(part);
        if (k) keys.add(k);
      }
    }
  }
  return keys;
}

/**
 * Compare a vault with a brain. opts: { since: 'YYYY-MM-DD' }. A note dated before `since` is out of
 * the window; an undated note is always in it (never dropped for lack of a date). Returns
 * { since, inWindow, accounted, missing, undated, outOfWindow, missingNotes: [rel] }.
 * Throws when either folder can't be read.
 */
function checkCoverage(vaultDir, brainDir, opts) {
  const since = opts && opts.since;
  if (!F.isRealDate(since)) throw new Error(`not a date: ${since}`);
  for (const d of [vaultDir, brainDir]) if (!fs.statSync(d).isDirectory()) throw new Error('not a folder');
  const notes = F.listNotes(vaultDir);
  const byName = new Map();
  for (const rel of notes) {
    const base = targetKey(rel.split('/').pop());
    byName.set(base, (byName.get(base) || 0) + 1);
  }
  const targets = brainTargets(brainDir);
  const out = { since, inWindow: 0, accounted: 0, missing: 0, undated: 0, outOfWindow: 0, missingNotes: [] };
  for (const rel of notes) {
    const r = F.readNoteResult(vaultDir, rel);
    const day = noteDay(rel, r.text);
    if (day && day < since) { out.outOfWindow += 1; continue; }
    out.inWindow += 1;
    if (!day) out.undated += 1;
    const full = targetKey(rel);
    const base = targetKey(rel.split('/').pop());
    const found = targets.has(full) || (byName.get(base) === 1 && targets.has(base));
    if (found) out.accounted += 1;
    else { out.missing += 1; out.missingNotes.push(rel); }
  }
  return out;
}

module.exports = { monthsBefore, noteDay, targetKey, brainTargets, checkCoverage };
