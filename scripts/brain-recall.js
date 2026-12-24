#!/usr/bin/env node
'use strict';
// S89: the recall test (docs/BRAIN-FORMAT.md "The recall test"; D-125).
//   node scripts/brain-recall.js --questions <file> --vault <folder> --brain <folder>
//        [--answers-before <file>] [--answers-after <file>] [--today YYYY-MM-DD] [--json]
// Prints only question ids, the two counts and the verdict, never a question or an answer.
// Exit 0 on pass (after >= before), 1 on fail, 2 when an input can't be read.

const path = require('path');
const { run } = require('./lib/brain-recall.js');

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
  if (o.today !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(o.today)) { io.err('brain-recall: --today must be YYYY-MM-DD\n'); return 2; }
  let r;
  try { r = run(o); } catch (e) { io.err(`brain-recall: ${e.message}\n`); return 2; }
  if (o.json) io.out(`${JSON.stringify(r, null, 2)}\n`);
  else {
    const lines = [`before (plain search): ${r.before} of ${r.total} right and sourced`, `after (the brain): ${r.after} of ${r.total} right and sourced`, `verdict: ${r.verdict}`];
    for (const p of r.perQuestion) if (p.before !== p.after) lines.push(`  ${p.id}: ${p.before ? 'right' : 'missed'} before, ${p.after ? 'right' : 'missed'} after`);
    io.out(`${lines.join('\n')}\n`);
  }
  return r.verdict === 'pass' ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) });
}

module.exports = { main };
