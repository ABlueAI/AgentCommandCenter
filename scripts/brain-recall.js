#!/usr/bin/env node
'use strict';
// S89: the recall test (docs/BRAIN-FORMAT.md "The recall test"; D-125).
//   node scripts/brain-recall.js --questions <file> --vault <folder> --brain <folder>
//        [--answers-before <file>] [--answers-after <file>] [--today YYYY-MM-DD] [--json]
// Prints only question ids, the two counts and the verdict, never a question or an answer.
// Exit 0 on pass (after >= before, and at least one right), 1 on fail, 2 when an input can't be read
// or an answers file has a key that is not a question id.

const path = require('path');
const { run } = require('./lib/brain-recall.js');
const { isRealDate } = require('./lib/brain-format.js');

const FLAGS = { '--questions': 'questions', '--vault': 'vault', '--brain': 'brain', '--answers-before': 'answersBefore', '--answers-after': 'answersAfter', '--today': 'today' };

function main(argv, io) {
  const o = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { o.json = true; continue; }
    const key = FLAGS[a];
    if (!key || argv[i + 1] === undefined || argv[i + 1].startsWith('--')) { io.err(`brain-recall: unknown or empty argument: ${a}\n`); return 2; }
    o[key] = key === 'today' ? argv[i + 1] : path.resolve(argv[i + 1]);
    i++;
  }
  for (const k of ['questions', 'vault', 'brain']) if (!o[k]) { io.err(`brain-recall: --${k} is required\n`); return 2; }
  if (o.today !== undefined && !isRealDate(o.today)) { io.err('brain-recall: --today must be a real day, YYYY-MM-DD\n'); return 2; }
  let r;
  try { r = run(o); } catch (e) { io.err(`brain-recall: ${e.message}\n`); return 2; }
  if (o.json) io.out(`${JSON.stringify(r, null, 2)}\n`);
  else {
    const side = (n, a) => (n ? `; ${n.read} notes read, ${n.skipped} skipped${n.leftOut ? `, ${n.leftOut} in the brain folder left out` : ''}` : '; a session\'s answers file') + `; ${a} of ${r.total} answered`;
    const lines = [
      `before (plain search): ${r.before} of ${r.total} right and sourced${side(r.notes.before, r.answered.before)}`,
      `after (the brain): ${r.after} of ${r.total} right and sourced${side(r.notes.after, r.answered.after)}`,
      `verdict: ${r.verdict}`,
    ];
    if (r.notes.after && r.notes.after.skipped) lines.push(`  ${r.notes.after.skipped} brain notes are not filed and were not used (node scripts/brain-check.js lists them)`);
    for (const p of r.perQuestion) if (p.before !== p.after) lines.push(`  ${p.id}: ${p.before ? 'right' : 'missed'} before, ${p.after ? 'right' : 'missed'} after`);
    io.out(`${lines.join('\n')}\n`);
  }
  return r.verdict === 'pass' ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) });
}

module.exports = { main };
