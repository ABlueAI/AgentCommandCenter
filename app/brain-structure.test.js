'use strict';
// Run: node app/brain-structure.test.js
// S89, part 1: the brain's note format (docs/BRAIN-FORMAT.md), its checker (scripts/brain-check.js)
// and the recall test's runner (scripts/brain-recall.js), on the made-up vault in
// app/test-fixtures/brain-vault/ (vault/ before the pass, brain/ after it, questions.json). Nothing
// in it comes from Blue's vault.

const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../scripts/lib/brain-format.js');
const R = require('../scripts/lib/brain-recall.js');
const check = require('../scripts/brain-check.js');
const recall = require('../scripts/brain-recall.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const FIX = path.join(__dirname, 'test-fixtures', 'brain-vault');
const VAULT = path.join(FIX, 'vault');
const BRAIN = path.join(FIX, 'brain');
const QUESTIONS = path.join(FIX, 'questions.json');
const TODAY = '2026-12-24';
const cli = (fn, argv) => { let out = '', err = ''; const code = fn(argv, { out: (s) => { out += s; }, err: (s) => { err += s; } }); return { code, out, err }; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-structure-'));
const copyBrain = () => { const d = fs.mkdtempSync(path.join(tmp, 'brain-')); fs.cpSync(BRAIN, d, { recursive: true }); return d; };
const write = (dir, rel, text) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const note = (fm, body) => `---\n${Object.entries(fm).map(([k, v]) => `${k}: "${v}"`).join('\n')}\n---\n\n# Note\n\n${body}\n`;
// Every fact text and note title in the made-up brain, to prove no report prints one.
const secrets = [];
for (const rel of F.listNotes(BRAIN)) {
  for (const line of fs.readFileSync(path.join(BRAIN, ...rel.split('/')), 'utf8').split('\n')) {
    const f = F.readFact(line);
    if (f) secrets.push(f.text);
  }
}

try {
  process.stdout.write('\nthe fact format\n');
  const good = F.readFact('- [fact] The boat shop is on Pier 7 (source: [[2026-11-20]]; valid_at: 2026-11-20; trust: confirmed)');
  assert(good && good.text === 'The boat shop is on Pier 7' && good.fields.source === '[[2026-11-20]]' && good.fields.valid_at === '2026-11-20' && good.fields.trust === 'confirmed', 'a fact line gives its text, source, start date and trust tier');
  assert(F.factProblems(good).length === 0, 'a complete fact has no problems');
  assert(F.readFact('- [idea] Not a fact (source: x)') === null && F.readFact('plain text') === null, 'other observations and plain lines are not facts');
  const p = (line) => F.factProblems(F.readFact(line));
  assert(p('- [fact] No context at all').join() === 'no-source,no-date,no-trust', 'a fact with no context lacks a source, a date and a trust tier');
  assert(p('- [fact] X (source: a; valid_at: 2026-02-30; trust: notes)').includes('bad-date'), 'an impossible date is refused');
  assert(p('- [fact] X (source: a; valid_at: 2026-10-01; invalid_at: 2026-09-01; trust: notes)').includes('ends-before-it-starts'), 'a fact that ends before it starts is refused');
  assert(p('- [fact] X (source: a; valid_at: 2026-10-01; trust: rumour)').includes('bad-trust'), 'a trust tier outside the four is refused');
  assert(F.TRUST_TIERS.join() === 'confirmed,notes,tool,untrusted', 'the four trust tiers are GBrain\'s');

  process.stdout.write('\nthe checker on the made-up brain\n');
  const r = F.checkBrain(BRAIN);
  assert(r.read === 6 && r.filed === 5 && r.unfiled === 1, `it reads 6 notes, files 5 and lists 1 unfiled (got ${r.read}, ${r.filed}, ${r.unfiled})`);
  assert(r.facts === 26 && r.incompleteFacts === 0, `it counts 26 facts, none incomplete (got ${r.facts}, ${r.incompleteFacts})`);
  assert(r.coreBytes > 0 && r.notes.filter((n) => n.tier === 'core').length === 1, 'the core is counted apart from the archive');
  const text = cli(check.main, [BRAIN]);
  assert(text.code === 1 && /^read 6, filed 5, unfiled 1;/.test(text.out) && text.out.includes('unfiled: no-date  Unfiled/Loose page.md'), 'it prints the counts and "unfiled: <reason>" with the note, and exits 1');
  const counts = cli(check.main, [BRAIN, '--counts']);
  assert(counts.out.trim().split('\n').length === 1 && !counts.out.includes('Loose page'), '--counts prints the counts line only');
  const json = JSON.parse(cli(check.main, [BRAIN, '--json']).out);
  assert(json.read === 6 && json.unfiledNotes.length === 1 && json.unfiledNotes[0].reason === 'no-date', '--json gives the same counts and list');
  assert(secrets.length === 26 && secrets.every((s) => !text.out.includes(s) && !JSON.stringify(json).includes(s)), 'no report prints a fact');
  assert(cli(check.main, [path.join(tmp, 'missing')]).code === 2 && cli(check.main, []).code === 2, 'a missing folder or no folder exits 2');

  process.stdout.write('\nthe checker on broken notes (nothing is dropped)\n');
  const b = copyBrain();
  const fact = '- [fact] Made-up (source: [[x]]; valid_at: 2026-10-01; trust: notes)';
  write(b, 'Archive/Boat/Misfiled.md', note({ type: 'brain-note', tier: 'archive', topic: 'Car' }, fact));
  write(b, 'Core/Archive note in core.md', note({ type: 'brain-note', tier: 'archive', topic: 'Core' }, fact));
  write(b, 'Archive/Boat/Core in archive.md', note({ type: 'brain-note', tier: 'core' }, fact));
  write(b, 'Archive/Boat/No facts.md', note({ type: 'brain-note', tier: 'archive', topic: 'Boat' }, '- [idea] nothing dated'));
  write(b, 'Archive/Boat/Half sourced.md', note({ type: 'brain-note', tier: 'archive', topic: 'Boat' }, `${fact}\n- [fact] Secret-free undated line (source: [[y]]; trust: notes)`));
  write(b, 'Archive/Boat/Plain.md', '# just a page\n');
  write(b, 'Loose at the top.md', note({ type: 'brain-note', tier: 'archive', topic: 'Boat' }, fact));
  write(b, 'Unfiled/Odd reason.md', note({ type: 'brain-note', unfiled: 'because' }, ''));
  fs.writeFileSync(path.join(b, 'Archive', 'Boat', 'Binary.md'), Buffer.from([0xff, 0xfe, 0x00, 0xc3]));
  const rb = F.checkBrain(b);
  const reason = (rel) => (rb.notes.find((n) => n.rel === rel) || {}).reason;
  assert(rb.read === 15 && rb.filed === 5 && rb.unfiled === 10, `every note is counted, filed or unfiled (got ${rb.read}, ${rb.filed}, ${rb.unfiled})`);
  assert(reason('Archive/Boat/Misfiled.md') === 'wrong-folder', 'a topic that isn\'t its folder is wrong-folder');
  assert(reason('Core/Archive note in core.md') === 'wrong-folder' && reason('Archive/Boat/Core in archive.md') === 'wrong-folder', 'core and archive never mix: a note in the other\'s folder is wrong-folder');
  assert(reason('Archive/Boat/No facts.md') === 'no-facts', 'a note with no fact is not filed');
  assert(reason('Archive/Boat/Half sourced.md') === 'incomplete-facts', 'a note with one undated fact is not filed');
  const half = rb.notes.find((n) => n.rel === 'Archive/Boat/Half sourced.md');
  assert(half.factProblems.length === 1 && half.factProblems[0].problems.join() === 'no-date' && half.factProblems[0].line === 10, 'the undated fact is listed by its line, with its problem');
  assert(reason('Archive/Boat/Plain.md') === 'no-front-matter' && reason('Loose at the top.md') === 'wrong-folder', 'a plain page and a note outside the folders are listed');
  assert(reason('Unfiled/Odd reason.md') === 'other', 'an unknown unfiled reason is listed as "other"');
  assert(reason('Archive/Boat/Binary.md') === 'unreadable', 'a note that isn\'t text is listed as unreadable');
  const bout = cli(check.main, [b]).out;
  assert(bout.includes('fact: no-date  Archive/Boat/Half sourced.md:10') && !bout.includes('Secret-free undated line'), 'the report gives the path and line of an incomplete fact, not its text');

  process.stdout.write('\nthe recall test\n');
  const qs = R.loadQuestions(QUESTIONS);
  assert(qs.length === 20, 'the made-up questions file has 20 questions');
  const res = R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, today: TODAY });
  assert(res.before === 15 && res.after === 20 && res.verdict === 'pass', `plain search 15, the brain 20: pass (got ${res.before}, ${res.after}, ${res.verdict})`);
  const changed = res.perQuestion.filter((x) => !x.before && x.after).map((x) => x.id).join();
  assert(changed === 'q02,q06,q11,q15,q18', 'the five facts that changed are the ones plain search gets wrong (it finds the old answer)');
  // A brain whose facts lost their sources answers nothing that counts: the verdict fails.
  const nb = copyBrain();
  for (const rel of F.listNotes(nb)) {
    const f = path.join(nb, ...rel.split('/'));
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/source: [^;]+; /g, ''));
  }
  const bad = R.run({ questions: QUESTIONS, vault: VAULT, brain: nb, today: TODAY });
  assert(bad.after === 0 && bad.verdict === 'fail', 'facts without a source count for nothing, and the verdict is fail');
  // An ended fact is not today's answer, but it was before it ended.
  const early = R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, today: '2026-10-01' });
  assert(early.perQuestion.find((x) => x.id === 'q02').after === false, 'on a day before the change, the brain gives the old fact (which the key marks stale)');
  const out = cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', BRAIN, '--today', TODAY]);
  assert(out.code === 0 && out.out.includes('before (plain search): 15 of 20') && out.out.includes('verdict: pass'), 'the command prints both counts and the verdict, and exits 0 on pass');
  const allText = JSON.stringify(JSON.parse(fs.readFileSync(QUESTIONS, 'utf8')).questions.map((q) => q.expect.replace(/\\/g, '')));
  assert(secrets.every((s) => !out.out.includes(s)) && JSON.parse(allText).every((e) => !out.out.includes(e)), 'it prints no answer and no answer key');
  const failed1 = cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', nb, '--today', TODAY]);
  assert(failed1.code === 1 && failed1.out.includes('verdict: fail'), 'it exits 1 on fail');

  process.stdout.write('\nthe recall test with a session\'s answers\n');
  const aBefore = path.join(tmp, 'before.json');
  const aAfter = path.join(tmp, 'after.json');
  fs.writeFileSync(aBefore, JSON.stringify({ q01: { answer: 'every 100 hours', source: 'Daily/2026-10-03.md' }, q02: { answer: 'Pier 7', source: 'a note I remember' } }));
  fs.writeFileSync(aAfter, JSON.stringify({ q01: { answer: 'every 100 hours', source: '[[Boat facts]]' }, q02: { answer: 'Pier 7', source: 'https://example.invalid/receipt' } }));
  const ses = R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, answersBefore: aBefore, answersAfter: aAfter, today: TODAY });
  assert(ses.before === 1 && ses.after === 2 && ses.verdict === 'pass', `a source that names no note doesn't count; a real note or a URL does (got ${ses.before}, ${ses.after})`);

  process.stdout.write('\nthe questions file is checked\n');
  const qBad = (doc) => { const f = path.join(tmp, `q-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc)); try { R.loadQuestions(f); return null; } catch (e) { return e.message; } };
  const twenty = JSON.parse(fs.readFileSync(QUESTIONS, 'utf8')).questions;
  assert(/19 questions, not 20/.test(qBad({ questions: twenty.slice(1) })), 'a file without exactly 20 questions is refused');
  assert(/used twice/.test(qBad({ questions: twenty.map((q, i) => Object.assign({}, q, { id: i < 2 ? 'same' : q.id })) })), 'two questions with one id are refused');
  assert(/no search terms/.test(qBad({ questions: twenty.map((q, i) => Object.assign({}, q, i === 0 ? { terms: [] } : {})) })), 'a question with no terms is refused');
  assert(/unreadable/.test(qBad('not json')), 'a file that isn\'t JSON is refused');
  assert(cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT]).code === 2, 'a run without the brain folder exits 2');
  assert(cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', path.join(tmp, 'none')]).code === 2, 'a brain folder that doesn\'t exist exits 2');

  process.stdout.write('\nthe format note\n');
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'BRAIN-FORMAT.md'), 'utf8');
  for (const word of [...F.TRUST_TIERS, ...F.UNFILED_REASONS, 'valid_at', 'invalid_at', 'Brain/Core/', 'Brain/Archive/<topic>/', 'Brain/Unfiled/']) {
    assert(doc.includes(word), `docs/BRAIN-FORMAT.md names ${word}`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

process.stdout.write(`\nbrain-structure: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
