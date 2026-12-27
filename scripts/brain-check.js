#!/usr/bin/env node
'use strict';
// S89: check a brain folder (Blue's sorted notes, docs/BRAIN-FORMAT.md) against its format. Not the
// shared brain of the four masters (scripts/brain.js): that one is the project's records.
//   node scripts/brain-check.js <brain folder> [--counts] [--json]
// Prints the counts read, filed, unfiled and loose, each unfiled note as "unfiled: <reason>" with its path,
// each incomplete fact with its path and line, and the core's size; never a note's text or a fact.
// --counts prints only the counts (what S89's PR gives). Exit 0 when every note is filed or loose
// (a page that is not a brain note, outside Core/, Archive/ and Unfiled/), 1 when a note is unfiled
// or a fact is incomplete, 2 when the folder can't be read or the arguments are wrong.

const path = require('path');
const { checkBrain } = require('./lib/brain-format.js');

function report(r, opts) {
  const counts = { read: r.read, filed: r.filed, unfiled: r.unfiled, loose: r.loose, facts: r.facts, incompleteFacts: r.incompleteFacts, coreBytes: r.coreBytes };
  if (opts.json) {
    const out = opts.counts ? counts : Object.assign({}, counts, {
      unfiledNotes: r.notes.filter((n) => n.status === 'unfiled').map((n) => ({ path: n.rel, reason: n.reason })),
      looseNotes: r.notes.filter((n) => n.status === 'loose').map((n) => n.rel),
      incomplete: r.notes.flatMap((n) => n.factProblems.map((p) => ({ path: n.rel, line: p.line, problems: p.problems }))),
    });
    return `${JSON.stringify(out, null, 2)}\n`;
  }
  const lines = [`read ${r.read}, filed ${r.filed}, unfiled ${r.unfiled}, loose ${r.loose}; facts ${r.facts}, incomplete ${r.incompleteFacts}; core ${r.coreBytes} bytes`];
  if (!opts.counts) {
    for (const n of r.notes) if (n.status === 'unfiled') lines.push(`unfiled: ${n.reason}  ${n.rel}`);
    for (const n of r.notes) if (n.status === 'loose') lines.push(`loose (not a brain note, outside Core, Archive and Unfiled): ${n.rel}`);
    for (const n of r.notes) for (const p of n.factProblems) lines.push(`fact: ${p.problems.join(', ')}  ${n.rel}:${p.line}`);
  }
  return `${lines.join('\n')}\n`;
}

function main(argv, io) {
  const opts = { counts: false, json: false, dir: null };
  for (const a of argv) {
    if (a === '--counts') opts.counts = true;
    else if (a === '--json') opts.json = true;
    else if (!a.startsWith('--') && !opts.dir) opts.dir = a;
    else { io.err(`brain-check: unknown argument: ${a}\n`); return 2; }
  }
  if (!opts.dir) { io.err('brain-check: give the brain folder\n'); return 2; }
  let r;
  try { r = checkBrain(path.resolve(opts.dir)); } catch (e) {
    io.err(`brain-check: can't read the folder (${(e && e.code) || (e && e.message) || 'error'})\n`);
    return 2;
  }
  io.out(report(r, opts));
  return r.unfiled === 0 && r.incompleteFacts === 0 ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) });
}

module.exports = { main, report };
