'use strict';
// S89: a seeded sample of a brain folder's facts (docs/BRAIN-FORMAT.md), for the Done-when line
// "a sample of 20 facts each carries a source and dates". No fact's text is ever reported: each
// drawn fact is its note's path, its line and the checker's fixed problem words. Only the count line
// (size, total, seed and how many are complete) goes in the pass's PR; the paths stay on Blue's PC,
// since a topic or note name in his vault can itself be private. The seed is printed, so anyone with
// the same folder can draw the same sample again and read those lines.

const F = require('./brain-format.js');

// mulberry32: a small, well-known 32-bit seeded generator. Not for secrets; only for a sample
// that is the same every time for the same seed.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Every fact the checker reads in a brain folder: [{ rel, line, problems }], in note and line order.
 * Only notes the checker read facts from count (a brain note in its right folder), the same facts
 * its "facts" count holds. Nothing of a fact's text is in the result.
 */
function listFacts(dir) {
  const facts = [];
  for (const rel of F.listNotes(dir)) {
    const r = F.readNoteResult(dir, rel);
    const checked = F.checkNote(rel, r.text, r.failure);
    if (!checked.facts) continue;
    const lines = F.splitLines(r.text);
    const fm = F.frontMatter(lines);
    for (let i = fm.bodyStart; i < lines.length; i++) {
      const fact = F.readFact(lines[i]);
      if (fact) facts.push({ rel, line: i + 1, problems: F.factProblems(fact) });
    }
    // The two readings must agree, or the sample would come from other facts than the checker's.
    const here = facts.filter((f) => f.rel === rel).length;
    if (here !== checked.facts) throw new Error(`brain-sample: ${rel}: read ${here} facts, the checker read ${checked.facts}`);
  }
  return facts;
}

/**
 * Draws `size` facts without repeats (all of them when there are fewer), by a partial
 * Fisher-Yates shuffle with the given seed, then sorts the drawn ones by note and line.
 * Returns { seed, total, size, complete, sample: [{ rel, line, text, source, date, endDate, trust, problems }] }.
 * A drawn fact is complete only when it has no problem at all (the same rule as the checker's).
 */
function sampleFacts(facts, size, seed) {
  const pick = facts.slice();
  const next = rng(seed);
  const n = Math.min(size, pick.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(next() * (pick.length - i));
    [pick[i], pick[j]] = [pick[j], pick[i]];
  }
  const sample = pick.slice(0, n)
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : a.line - b.line))
    .map((f) => ({
      rel: f.rel,
      line: f.line,
      text: !f.problems.includes('no-text'),
      source: !f.problems.includes('no-source'),
      date: !f.problems.includes('no-date') && !f.problems.includes('bad-date'),
      endDate: !f.problems.includes('bad-end-date') && !f.problems.includes('ends-before-it-starts'),
      trust: !f.problems.includes('no-trust') && !f.problems.includes('bad-trust'),
      problems: f.problems,
    }));
  return { seed, total: facts.length, size: n, complete: sample.filter((s) => s.problems.length === 0).length, sample };
}

module.exports = { rng, listFacts, sampleFacts };
