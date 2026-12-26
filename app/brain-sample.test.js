'use strict';
// Run: node app/brain-sample.test.js
// S89: the seeded sample of facts (scripts/brain-sample.js, scripts/lib/brain-sample.js) on the
// made-up brain in app/test-fixtures/brain-vault/brain/. Nothing in it comes from Blue's vault.

const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../scripts/lib/brain-format.js');
const S = require('../scripts/lib/brain-sample.js');
const sample = require('../scripts/brain-sample.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const BRAIN = path.join(__dirname, 'test-fixtures', 'brain-vault', 'brain');
const cli = (argv, seed) => {
  let out = '', err = '';
  const code = sample.main(argv, { out: (s) => { out += s; }, err: (s) => { err += s; } }, seed ? () => seed : undefined);
  return { code, out, err };
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sample-'));
const copyBrain = () => { const d = fs.mkdtempSync(path.join(tmp, 'brain-')); fs.cpSync(BRAIN, d, { recursive: true }); return d; };
const write = (dir, rel, text) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
// Every fact's text in the made-up brain, to prove no report prints one.
const secrets = [];
for (const rel of F.listNotes(BRAIN)) {
  for (const line of fs.readFileSync(path.join(BRAIN, ...rel.split('/')), 'utf8').split('\n')) {
    const f = F.readFact(line);
    if (f) secrets.push(f.text);
  }
}
const key = (f) => `${f.rel}:${f.line}`;

try {
  process.stdout.write('\nthe facts it draws from\n');
  const facts = S.listFacts(BRAIN);
  const checked = F.checkBrain(BRAIN);
  assert(facts.length === checked.facts && facts.length === 26, `it reads the same ${checked.facts} facts as the checker`);
  assert(new Set(facts.map(key)).size === facts.length, 'each fact is one note and line');
  const lineOf = (f) => fs.readFileSync(path.join(BRAIN, ...f.rel.split('/')), 'utf8').split('\n')[f.line - 1];
  assert(facts.every((f) => F.readFact(lineOf(f).replace(/\r$/, '')) !== null), 'each line number points at a fact line (counted from 1)');
  assert(secrets.length === 26 && facts.every((f) => Object.keys(f).join() === 'rel,line,problems'), 'a listed fact holds its place and problems, never its text');

  process.stdout.write('\nthe draw\n');
  const a = S.sampleFacts(facts, 20, 12345);
  const b = S.sampleFacts(facts, 20, 12345);
  assert(a.size === 20 && a.total === 26 && a.seed === 12345, 'a sample of 20 of 26, with its seed');
  assert(JSON.stringify(a) === JSON.stringify(b), 'the same seed draws the same sample');
  assert(new Set(a.sample.map(key)).size === 20, 'no fact is drawn twice');
  const sorted = a.sample.map(key);
  assert(sorted.every((k, i) => i === 0 || a.sample[i - 1].rel < a.sample[i].rel || (a.sample[i - 1].rel === a.sample[i].rel && a.sample[i - 1].line < a.sample[i].line)), 'the sample is listed by note and line');
  assert(a.complete === 20 && a.sample.every((f) => f.source && f.date && f.endDate && f.trust), 'every drawn fact in the made-up brain carries a source and dates');
  const seen = new Set();
  let differ = 0;
  for (let seed = 0; seed < 200; seed++) {
    const s = S.sampleFacts(facts, 20, seed);
    for (const f of s.sample) seen.add(key(f));
    if (s.sample.map(key).join() !== sorted.join()) differ += 1;
  }
  assert(seen.size === 26, 'over 200 seeds every fact is drawn at least once');
  assert(differ >= 190, `other seeds draw other samples (${differ} of 200 differ from seed 12345's)`);
  const all = S.sampleFacts(facts, 50, 1);
  assert(all.size === 26 && all.sample.length === 26, 'asking for more facts than there are gives them all');
  assert(S.sampleFacts([], 20, 1).size === 0, 'no facts, an empty sample');
  const r1 = S.rng(7), r2 = S.rng(7);
  const xs = Array.from({ length: 1000 }, () => r1());
  assert(xs.every((x) => x >= 0 && x < 1) && xs.every((x) => x === r2()), 'the generator gives numbers from 0 up to 1, the same for the same seed');

  process.stdout.write('\nan incomplete fact\n');
  const d = copyBrain();
  const bad = `---\ntype: "brain-note"\ntier: "archive"\ntopic: "Boat"\n---\n\n# Note\n\n- [fact] Made-up gap one (valid_at: 2026-10-01; trust: notes)\n- [fact] Made-up gap two (source: [[x]]; valid_at: 2026-13-01; trust: notes)\n- [fact] Made-up gap three (source: [[x]]; valid_at: 2026-10-01; invalid_at: 2026-09-01)\n- [fact] (source: [[x]]; valid_at: 2026-10-01; trust: notes)\n- [fact] Made-up gap five (source: [[x]]; trust: notes)\n- [fact] Made-up gap six (source: [[x]]; valid_at: 2026-10-01; invalid_at: 2026-10-40; trust: rumour)\n`;
  write(d, 'Archive/Boat/Gaps.md', bad);
  const dl = S.listFacts(d);
  assert(dl.length === 32, 'the added note\'s six facts are read too');
  const ds = S.sampleFacts(dl, 32, 3);
  const gap = (n) => ds.sample.find((f) => f.rel === 'Archive/Boat/Gaps.md' && f.line === n);
  assert(gap(9) && !gap(9).source && gap(9).date, 'a fact with no source is marked so');
  assert(gap(10) && gap(10).source && !gap(10).date, 'a fact with an impossible start date has no start date');
  assert(gap(11) && !gap(11).endDate && !gap(11).trust, 'an end before the start and a missing trust tier are marked');
  assert(gap(12) && !gap(12).text && gap(12).source && gap(12).date, 'a fact with no text is marked so');
  assert(gap(13) && !gap(13).date && gap(13).source, 'a fact with no start date is marked so');
  assert(gap(14) && !gap(14).endDate && !gap(14).trust, 'an impossible end date and an unknown trust tier are marked');
  assert(ds.complete === 26, 'only the complete facts count as complete');
  const dc = cli([d, '--size', '32', '--seed', '3']);
  assert(dc.code === 1 && dc.out.startsWith('sample 32 of 32 facts, seed 3: 26 of 32 complete (a source, dates, text and a trust tier)\n'), 'the command exits 1 and counts 26 of 32');
  assert(dc.out.includes('no source  Archive/Boat/Gaps.md:9\n') && dc.out.includes('bad start date  Archive/Boat/Gaps.md:10\n') && dc.out.includes('ends before it starts, no trust tier  Archive/Boat/Gaps.md:11\n'), 'it names each gap by note and line in fixed words');
  assert(dc.out.includes('no text  Archive/Boat/Gaps.md:12\n') && dc.out.includes('no start date  Archive/Boat/Gaps.md:13\n') && dc.out.includes('bad end date, bad trust tier  Archive/Boat/Gaps.md:14\n'), 'no text, a missing start date, a bad end date and a bad trust tier each have their word');
  const lines = dc.out.trim().split('\n').slice(1);
  assert(lines.filter((l) => l.startsWith('complete  ')).length === 26, 'the count line agrees with the lines that say complete (review run 1)');
  assert(!dc.out.includes('Made-up gap'), 'no fact\'s text is printed for an incomplete fact either');

  process.stdout.write('\nnotes the checker skips\n');
  const k = copyBrain();
  write(k, 'Core/Filed wrong.md', `---\ntype: "brain-note"\ntier: "archive"\ntopic: "Boat"\n---\n\n- [fact] Made-up skipped one (source: [[x]]; valid_at: 2026-10-01; trust: notes)\n`);
  write(k, 'Unfiled/Held.md', `---\ntype: "brain-note"\nunfiled: "no-date"\n---\n\n- [fact] Made-up skipped two (source: [[x]]; valid_at: 2026-10-01; trust: notes)\n`);
  const kl = S.listFacts(k);
  assert(kl.length === 26 && kl.length === F.checkBrain(k).facts, 'facts in a note the checker doesn\'t read facts from are not drawn');
  assert(kl.every((f) => f.rel !== 'Core/Filed wrong.md' && f.rel !== 'Unfiled/Held.md'), 'neither skipped note is in the list');

  process.stdout.write('\nline ends\n');
  const w = copyBrain();
  const crlf = fs.readFileSync(path.join(BRAIN, 'Archive', 'Boat', 'Boat facts.md'), 'utf8').replace(/\r?\n/g, '\r\n');
  write(w, 'Archive/Boat/Boat facts.md', crlf);
  assert(JSON.stringify(S.listFacts(w)) === JSON.stringify(facts), 'a note with Windows line ends gives the same facts and lines');

  process.stdout.write('\nthe command\n');
  const c = cli([BRAIN, '--seed', '12345']);
  assert(c.code === 0 && c.out.split('\n')[0] === 'sample 20 of 26 facts, seed 12345: 20 of 20 complete (a source, dates, text and a trust tier)', 'the first line gives the size, the total, the seed and the count');
  assert(c.out.trim().split('\n').length === 21 && c.out.trim().split('\n').slice(1).every((l) => /^complete {2}\S.*:\d+$/.test(l)), 'then one line per drawn fact: its state, note and line');
  assert(secrets.every((x) => !c.out.includes(x)), 'no fact\'s text is printed');
  const j = cli([BRAIN, '--seed', '12345', '--json']);
  const jr = JSON.parse(j.out);
  assert(j.code === 0 && jr.seed === 12345 && jr.size === 20 && jr.complete === 20 && secrets.every((x) => !j.out.includes(x)), '--json gives the same sample, and no fact\'s text');
  const rnd = cli([BRAIN], 987654);
  assert(rnd.code === 0 && rnd.out.startsWith('sample 20 of 26 facts, seed 987654:'), 'with no seed given, the chosen one is printed');
  const again = cli([BRAIN, '--seed', '987654']);
  assert(again.out === rnd.out, 'and that seed draws the same sample again');
  const real = cli([BRAIN]);
  assert(real.code === 0 && /^sample 20 of 26 facts, seed \d+:/.test(real.out), 'a real random seed is a whole number');
  assert(cli([BRAIN, '--size', '5', '--seed', '1']).out.startsWith('sample 5 of 26 facts, seed 1: 5 of 5'), '--size sets how many are drawn');
  assert(cli([BRAIN, '--seed', '4294967295']).code === 0, 'the highest seed is taken');
  const cnt = cli([BRAIN, '--seed', '12345', '--counts']);
  assert(cnt.code === 0 && cnt.out === `${c.out.split('\n')[0]}\n` && !cnt.out.includes('.md'), '--counts prints only the count line, with no note path (review run 1)');
  const cj = JSON.parse(cli([BRAIN, '--seed', '12345', '--counts', '--json']).out);
  assert(Object.keys(cj).join() === 'seed,total,size,complete', '--counts --json gives only the counts');
  const notDir = path.join(tmp, 'a-file');
  fs.writeFileSync(notDir, 'x');
  const nd = cli([notDir]);
  assert(nd.code === 2 && /can't read the folder \(ENOTDIR: /.test(nd.err), 'a path that is a file is a folder error, with its code and path');
  for (const argv of [[BRAIN, '--size', '0'], [BRAIN, '--size', 'x'], [BRAIN, '--size'], [BRAIN, '--seed', '-1'], [BRAIN, '--seed', '4294967296'], [BRAIN, '--seed', '1.5'], [BRAIN, '--what'], [BRAIN, BRAIN], []]) {
    const r = cli(argv);
    assert(r.code === 2 && r.out === '' && r.err.startsWith('brain-sample: '), `exit 2 and a message for: ${JSON.stringify(argv.map((x) => (x === BRAIN ? '<brain>' : x)))}`);
  }
  assert(cli([path.join(tmp, 'none')]).code === 2, 'a folder that doesn\'t exist exits 2');
  const empty = fs.mkdtempSync(path.join(tmp, 'empty-'));
  const e = cli([empty, '--seed', '1']);
  assert(e.code === 1 && e.out.startsWith('sample 0 of 0 facts, seed 1: 0 of 0'), 'a folder with no facts exits 1: an empty sample proves nothing');

  process.stdout.write('\nthe format note\n');
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'BRAIN-FORMAT.md'), 'utf8');
  assert(doc.includes('node scripts/brain-sample.js'), 'docs/BRAIN-FORMAT.md says how to draw the sample');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

process.stdout.write(`\nbrain-sample: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
