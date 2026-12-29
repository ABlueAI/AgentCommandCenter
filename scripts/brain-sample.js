#!/usr/bin/env node
'use strict';
// S89: draw a seeded sample of a brain folder's facts and say whether each carries a source and
// dates (docs/BRAIN-FORMAT.md, "The sample of facts"). Prints a count line, then each drawn fact's
// note path, line and fixed words, never a note's text or a fact. Only the count line goes in the
// pass's PR (`--counts` prints only that line): the path lines are for checking on Blue's PC, since
// a topic or note name in his vault can itself be private.
//   node scripts/brain-sample.js <brain folder> [--size N] [--seed S] [--counts] [--json]
// --size defaults to 20; --seed is a whole number from 0 to 4294967295, and when it is left out a
// random one is chosen and printed, so the same sample can be drawn again. Exit 0 when every
// sampled fact is complete, 1 when one isn't or the folder has no facts, 2 when the folder can't
// be read or the arguments are wrong.

const path = require('path');
const crypto = require('crypto');
const { listFacts, sampleFacts } = require('./lib/brain-sample.js');

const MAX_SEED = 4294967295;
// Each problem the checker can give (brain-format.js factProblems), in words. A problem missing
// here is printed as its own code, so no drawn fact with a problem is ever shown as complete.
const WORDS = {
  'no-text': 'no text', 'no-source': 'no source', 'no-date': 'no start date', 'bad-date': 'bad start date',
  'bad-end-date': 'bad end date', 'ends-before-it-starts': 'ends before it starts',
  'no-trust': 'no trust tier', 'bad-trust': 'bad trust tier',
};

function report(s, opts) {
  if (opts.json) {
    const out = opts.counts ? { seed: s.seed, total: s.total, size: s.size, complete: s.complete } : s;
    return `${JSON.stringify(out, null, 2)}\n`;
  }
  const lines = [`sample ${s.size} of ${s.total} facts, seed ${s.seed}: ${s.complete} of ${s.size} complete (a source, dates, text and a trust tier)`];
  if (!opts.counts) {
    for (const f of s.sample) {
      const words = f.problems.map((p) => WORDS[p] || p);
      lines.push(`${words.length ? words.join(', ') : 'complete'}  ${f.rel}:${f.line}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function wholeNumber(v, max) {
  if (!/^\d{1,10}$/.test(String(v))) return null;
  const n = Number(v);
  return n <= max ? n : null;
}

function main(argv, io, randomSeed = () => crypto.randomInt(0, MAX_SEED)) {
  const opts = { dir: null, size: 20, seed: null, json: false, counts: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--counts') opts.counts = true;
    else if (a === '--size' || a === '--seed') {
      const v = wholeNumber(argv[i + 1], a === '--size' ? 100000 : MAX_SEED);
      if (v === null || (a === '--size' && v === 0)) { io.err(`brain-sample: ${a} needs a whole number${a === '--size' ? ' from 1 to 100000' : ` from 0 to ${MAX_SEED}`}\n`); return 2; }
      opts[a.slice(2)] = v;
      i += 1;
    } else if (!a.startsWith('--') && !opts.dir) opts.dir = a;
    else { io.err(`brain-sample: unknown argument: ${a}\n`); return 2; }
  }
  if (!opts.dir) { io.err('brain-sample: give the brain folder\n'); return 2; }
  let facts;
  try { facts = listFacts(path.resolve(opts.dir)); } catch (e) {
    // A file-system error is the folder's; anything else (the count check in listFacts, a bug) is
    // the tool's own and says so, so a broken tool never looks like a wrong folder.
    if (e && typeof e.code === 'string' && e.syscall) io.err(`brain-sample: can't read the folder (${e.code}${e.path ? `: ${e.path}` : ''})\n`);
    else io.err(`brain-sample: internal error: ${(e && e.message) || e}\n`);
    return 2;
  }
  const seed = opts.seed === null ? randomSeed() : opts.seed;
  const s = sampleFacts(facts, opts.size, seed);
  io.out(report(s, opts));
  return s.size > 0 && s.complete === s.size ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) });
}

module.exports = { main, report };
