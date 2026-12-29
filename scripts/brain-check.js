#!/usr/bin/env node
'use strict';
// S89: check a brain folder (Blue's sorted notes, docs/BRAIN-FORMAT.md) against its format. Not the
// shared brain of the four masters (scripts/brain.js): that one is the project's records.
//   node scripts/brain-check.js <brain folder> [--counts] [--json] [--vault <vault folder> [--only <folder in it>]... [--since YYYY-MM-DD] [--today YYYY-MM-DD]]
// Prints the counts read, filed, unfiled and loose, each unfiled note as "unfiled: <reason>" with its path,
// each incomplete fact with its path and line, and the core's size; never a note's text or a fact.
// --counts prints only the counts (what S89's PR gives). Exit 0 when every note is filed or loose
// (a page that is not a brain note, outside Core/, Archive/ and Unfiled/), 1 when a note is unfiled
// or a fact is incomplete, 2 when the folder can't be read or the arguments are wrong.
// --vault also compares the vault with the brain (lib/brain-coverage.js): every vault note from
// --since on (default: 3 months before --today, which defaults to today in UTC) that no brain note
// cites or names in `original:` is listed as "missing: <path>", and the run exits 1. An older note
// that nothing cites but whose file changed since is listed too, and is not a failure. A linked folder or a
// .markdown file in the vault is never read: it is listed as "not looked into: <path>", and the run exits 1.
// A hidden folder with notes in it is listed too, and is not a failure.
// --only checks and names only the notes in that folder of the vault; give it again for another.

const path = require('path');
const { checkBrain, isRealDate } = require('./lib/brain-format.js');
const { checkCoverage, monthsBefore } = require('./lib/brain-coverage.js');

function report(r, opts, cov) {
  const counts = { read: r.read, filed: r.filed, unfiled: r.unfiled, loose: r.loose, facts: r.facts, incompleteFacts: r.incompleteFacts, coreBytes: r.coreBytes };
  const vaultCounts = cov && { since: cov.since, inWindow: cov.inWindow, accounted: cov.accounted, missing: cov.missing, undated: cov.undated, unreadable: cov.unreadable, outOfWindow: cov.outOfWindow, olderChanged: cov.olderChanged, notChecked: cov.notChecked, skipped: cov.skipped, hidden: cov.hidden };
  if (opts.json) {
    const out = opts.counts ? counts : Object.assign({}, counts, {
      unfiledNotes: r.notes.filter((n) => n.status === 'unfiled').map((n) => ({ path: n.rel, reason: n.reason })),
      looseNotes: r.notes.filter((n) => n.status === 'loose').map((n) => n.rel),
      incomplete: r.notes.flatMap((n) => n.factProblems.map((p) => ({ path: n.rel, line: p.line, problems: p.problems }))),
    });
    if (cov) out.vault = opts.counts ? vaultCounts : Object.assign({}, vaultCounts, { missingNotes: cov.missingNotes, olderChangedNotes: cov.olderChangedNotes, skippedItems: cov.skippedItems, hiddenItems: cov.hiddenItems });
    return `${JSON.stringify(out, null, 2)}\n`;
  }
  const lines = [`read ${r.read}, filed ${r.filed}, unfiled ${r.unfiled}, loose ${r.loose}; facts ${r.facts}, incomplete ${r.incompleteFacts}; core ${r.coreBytes} bytes`];
  if (cov) lines.push(`vault since ${cov.since}: ${cov.inWindow} notes, accounted ${cov.accounted}, missing ${cov.missing} (undated ${cov.undated}, unreadable ${cov.unreadable}; ${cov.outOfWindow} older left out, ${cov.olderChanged} of them changed since and cited by nothing${cov.notChecked ? `; ${cov.notChecked} outside --only not checked` : ''}${cov.skipped ? `; ${cov.skipped} not looked into` : ''}${cov.hidden ? `; ${cov.hidden} hidden` : ''})`);
  if (!opts.counts) {
    for (const n of r.notes) if (n.status === 'unfiled') lines.push(`unfiled: ${n.reason}  ${n.rel}`);
    for (const n of r.notes) if (n.status === 'loose') lines.push(`loose (not a brain note, outside Core, Archive and Unfiled): ${n.rel}`);
    for (const n of r.notes) for (const p of n.factProblems) lines.push(`fact: ${p.problems.join(', ')}  ${n.rel}:${p.line}`);
    if (cov) for (const rel of cov.missingNotes) lines.push(`missing: ${rel}`);
    if (cov) for (const rel of cov.olderChangedNotes) lines.push(`older, changed since ${cov.since} (not a failure): ${rel}`);
    if (cov) for (const s of cov.skippedItems) lines.push(`not looked into: ${s.path} (${s.why})`);
    if (cov) for (const rel of cov.hiddenItems) lines.push(`hidden, not looked into (not a failure): ${rel}`);
  }
  return `${lines.join('\n')}\n`;
}

function main(argv, io) {
  const opts = { counts: false, json: false, dir: null, vault: null, only: [], since: null, today: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--counts') opts.counts = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--vault' || a === '--only' || a === '--since' || a === '--today') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) { io.err(`brain-check: ${a} needs a value\n`); return 2; }
      if (a === '--only') opts.only.push(v); else opts[a.slice(2)] = v;
      i += 1;
    }
    else if (!a.startsWith('--') && !opts.dir) opts.dir = a;
    else { io.err(`brain-check: unknown argument: ${a}\n`); return 2; }
  }
  if (!opts.dir) { io.err('brain-check: give the brain folder\n'); return 2; }
  if ((opts.since || opts.today || opts.only.length) && !opts.vault) { io.err('brain-check: --only, --since and --today go with --vault\n'); return 2; }
  for (const k of ['since', 'today']) if (opts[k] && !isRealDate(opts[k])) { io.err(`brain-check: --${k} must be a date, YYYY-MM-DD\n`); return 2; }
  let r;
  try { r = checkBrain(path.resolve(opts.dir)); } catch (e) {
    io.err(`brain-check: can't read the folder (${(e && e.code) || (e && e.message) || 'error'})\n`);
    return 2;
  }
  let cov = null;
  if (opts.vault) {
    const since = opts.since || monthsBefore(opts.today || new Date().toISOString().slice(0, 10), 3);
    try { cov = checkCoverage(path.resolve(opts.vault), path.resolve(opts.dir), { since, only: opts.only }); } catch (e) {
      io.err(e && e.code ? `brain-check: can't read the vault or brain folder (${e.code})\n` : `brain-check: vault check failed (${(e && e.message) || 'error'})\n`);
      return 2;
    }
  }
  io.out(report(r, opts, cov));
  return r.unfiled === 0 && r.incompleteFacts === 0 && (!cov || (cov.missing === 0 && cov.skipped === 0)) ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) });
}

module.exports = { main, report };
