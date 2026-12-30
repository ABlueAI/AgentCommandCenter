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
const C = require('../scripts/lib/brain-coverage.js');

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
// Every fact's text in the made-up brain, to prove no report prints one.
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
  const paren = F.readFact('- [fact] The call went well (source: [[Marina call (November)]]; valid_at: 2026-11-03; trust: notes)');
  assert(paren && paren.text === 'The call went well' && paren.fields.source === '[[Marina call (November)]]' && F.factProblems(paren).length === 0, 'a source with parentheses in its note name keeps the whole context (Codex finding on 1c1dd98)');
  const url = F.readFact('- [fact] Y (source: https://example.com/wiki/Boat_(sail); valid_at: 2026-11-03; trust: tool)');
  assert(url && url.text === 'Y' && url.fields.source === 'https://example.com/wiki/Boat_(sail)' && F.factProblems(url).length === 0, 'a URL with parentheses is read whole');
  const inText = F.readFact('- [fact] Tea (green) is best (source: a; valid_at: 2026-11-03; trust: notes)');
  assert(inText && inText.text === 'Tea (green) is best' && inText.fields.source === 'a', 'parentheses in the fact text stay in the text');
  assert(F.readFact('- [fact] Odd ) one (source: a; valid_at: 2026-11-03; trust: notes)').fields.source === 'a', 'a stray ) in the text does not hide the context');
  assert(p('- [fact] Unbalanced source: a) ').join() === 'no-source,no-date,no-trust', 'a line whose parentheses never pair has no context');
  const longT = Date.now(); F.readFact(`- [fact] ${'('.repeat(200000)}x)`); F.readFact(`- [fact] x${')'.repeat(200000)}`);
  assert(Date.now() - longT < 2000, 'the context search stays fast on 200,000 parentheses');

  process.stdout.write('\nthe checker on the made-up brain\n');
  const r = F.checkBrain(BRAIN);
  assert(r.read === 6 && r.filed === 5 && r.unfiled === 1, `it reads 6 notes, files 5 and lists 1 unfiled (got ${r.read}, ${r.filed}, ${r.unfiled})`);
  assert(r.facts === 26 && r.incompleteFacts === 0, `it counts 26 facts, none incomplete (got ${r.facts}, ${r.incompleteFacts})`);
  assert(r.coreBytes > 0 && r.notes.filter((n) => n.tier === 'core').length === 1, 'the core is counted apart from the archive');
  const text = cli(check.main, [BRAIN]);
  assert(text.code === 1 && /^read 6, filed 5, unfiled 1, loose 0;/.test(text.out) && text.out.includes('unfiled: no-date  Unfiled/Loose page.md'), 'it prints the counts and "unfiled: <reason>" with the note, and exits 1');
  const counts = cli(check.main, [BRAIN, '--counts']);
  assert(counts.out.trim().split('\n').length === 1 && !counts.out.includes('Loose page'), '--counts prints the counts line only');
  const json = JSON.parse(cli(check.main, [BRAIN, '--json']).out);
  assert(json.read === 6 && json.unfiledNotes.length === 1 && json.unfiledNotes[0].reason === 'no-date', '--json gives the same counts and list');
  assert(secrets.length === 26 && secrets.every((s) => !text.out.includes(s) && !JSON.stringify(json).includes(s)), 'no report prints a fact');
  assert(cli(check.main, [path.join(tmp, 'missing')]).code === 2 && cli(check.main, []).code === 2, 'a missing folder or no folder exits 2');
  const clean = copyBrain();
  fs.rmSync(path.join(clean, 'Unfiled'), { recursive: true });
  assert(cli(check.main, [clean]).code === 0, 'a brain with every note filed exits 0');
  const oneBad = copyBrain();
  fs.rmSync(path.join(oneBad, 'Unfiled'), { recursive: true });
  const kf = path.join(oneBad, 'Archive', 'Kitchen', 'Kitchen facts.md');
  fs.writeFileSync(kf, fs.readFileSync(kf, 'utf8').replace('valid_at: 2026-10-05; ', ''));
  const ob = cli(check.main, [oneBad]);
  assert(ob.code === 1 && ob.out.includes('fact: no-date  Archive/Kitchen/Kitchen facts.md:'), 'one undated fact alone makes it exit 1, with that fact\'s line');
  // Windows line ends read the same.
  const crlf = copyBrain();
  for (const rel of F.listNotes(crlf)) { const f = path.join(crlf, ...rel.split('/')); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r?\n/g, '\r\n')); }
  const rc = F.checkBrain(crlf);
  assert(rc.filed === 5 && rc.facts === 26 && rc.incompleteFacts === 0, 'notes with Windows line ends are read the same');
  // A stray carriage return (\r\r\n, as a double conversion leaves) doesn't unfile a note.
  const crcrlf = copyBrain();
  for (const rel of F.listNotes(crcrlf)) { const f = path.join(crcrlf, ...rel.split('/')); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r?\n/g, '\r\r\n')); }
  const rcc = F.checkBrain(crcrlf);
  assert(rcc.filed === 5 && rcc.facts === 26 && rcc.incompleteFacts === 0, 'notes with a stray carriage return before each line end are read the same');
  // A long run of carriage returns with no line feed is read in linear time, not stalled on.
  const crStart = Date.now();
  const crLines = F.splitLines('\r'.repeat(1e6) + 'x');
  assert(crLines.length === 1 && Date.now() - crStart < 5000, 'a 1 MB run of carriage returns splits in linear time');
  assert(F.splitLines('a\r\r\nb\nc\r').join('|') === 'a|b|c', 'splitLines drops every carriage return before a line end');

  // Loose notes already in the brain folder (worker E's queue, 2026-12-24): Blue's own pages, not the
  // pass's, are counted apart and never unfiled; the same page inside the pass's folders stays unfiled.
  process.stdout.write('\nloose notes in the brain folder\n');
  {
    const lb = copyBrain();
    write(lb, 'Old page.md', '# a page Blue kept here before any pass\n\nMade-up loose line\n');
    write(lb, 'Ideas/Other type.md', note({ type: 'idea' }, 'Made-up idea'));
    write(lb, 'Ideas/Open.md', '---\ntitle: open\n\nno close\n');
    write(lb, 'Archive/Boat/Plain here.md', '# a plain page inside the archive\n');
    const rl = F.checkBrain(lb);
    const st = (rel) => (rl.notes.find((n) => n.rel === rel) || {}).status;
    assert(rl.read === 10 && rl.filed === 5 && rl.loose === 3 && rl.unfiled === 2, `loose: counted apart (got read ${rl.read}, filed ${rl.filed}, loose ${rl.loose}, unfiled ${rl.unfiled})`);
    assert(st('Old page.md') === 'loose' && st('Ideas/Other type.md') === 'loose' && st('Ideas/Open.md') === 'loose',
      'loose: a plain page, another note type and an open front matter outside Core, Archive and Unfiled are loose');
    assert(st('Archive/Boat/Plain here.md') === 'unfiled', 'loose: a plain page inside the pass\'s own folders stays unfiled');
    const out = cli(check.main, [lb]);
    assert(/^read 10, filed 5, unfiled 2, loose 3;/.test(out.out) && out.out.includes('loose (not a brain note, outside Core, Archive and Unfiled): Old page.md')
      && !out.out.includes('Made-up loose line') && !out.out.includes('Made-up idea'), 'loose: the checker names each loose note by path, never its text');
    const lj = JSON.parse(cli(check.main, [lb, '--json']).out);
    assert(lj.loose === 3 && lj.looseNotes.join() === 'Ideas/Open.md,Ideas/Other type.md,Old page.md', 'loose: --json lists them');
    const onlyLoose = copyBrain();
    fs.rmSync(path.join(onlyLoose, 'Unfiled'), { recursive: true });
    write(onlyLoose, 'Old page.md', '# kept\n');
    assert(cli(check.main, [onlyLoose]).code === 0, 'loose: a loose note alone doesn\'t fail the check');
    // The brain ignores loose notes: they are skipped there, as any note it doesn't file.
    assert(R.brainCandidates(lb, TODAY).skipped === 5, 'loose: the brain side uses no loose note');
    // Loose goes by the top folder, at any depth (review run 1, HIGH): a plain page anywhere under
    // Core/, Archive/ or Unfiled/ is the pass's and stays unfiled, so the check still fails it.
    const deep = copyBrain();
    for (const rel of ['Archive/No topic.md', 'Archive/Boat/sub/Deep.md', 'Core/sub/Deep.md', 'Unfiled/sub/Deep.md']) write(deep, rel, '# plain\n');
    const rd = F.checkBrain(deep);
    const sd = (rel) => (rd.notes.find((n) => n.rel === rel) || {}).status;
    assert(['Archive/No topic.md', 'Archive/Boat/sub/Deep.md', 'Core/sub/Deep.md', 'Unfiled/sub/Deep.md'].every((rel) => sd(rel) === 'unfiled') && rd.loose === 0,
      `loose: a plain page at any depth inside the pass's folders stays unfiled (got loose ${rd.loose})`);
    assert(cli(check.main, [deep]).code === 1, 'loose: such a page still fails the check');
  }

  // The brain folder inside the vault, as on Blue's PC: plain search leaves out the pass's notes, so
  // the before score is never fed by the brain it is measured against, and keeps Blue's loose pages.
  process.stdout.write('\nthe brain folder inside the vault\n');
  {
    const vin = fs.mkdtempSync(path.join(tmp, 'vault-in-'));
    fs.cpSync(VAULT, vin, { recursive: true });
    fs.cpSync(BRAIN, path.join(vin, 'Brain'), { recursive: true });
    write(vin, 'Brain/Old page.md', '# kept\n\nMade-up loose line\n');
    const p = R.plainCandidates(vin, path.join(vin, 'Brain'));
    const brainNotes = F.listNotes(BRAIN).length;
    assert(p.leftOut === brainNotes && p.read === 30 && !p.cands.some((c) => c.source.startsWith('Brain/') && c.source !== 'Brain/Old page.md'),
      `inside: the pass's ${brainNotes} notes are left out, the loose page stays (got read ${p.read}, left out ${p.leftOut})`);
    assert(p.cands.some((c) => c.source === 'Brain/Old page.md'), 'inside: a loose page in the brain folder stays in the plain search');
    const inside = R.run({ questions: QUESTIONS, vault: vin, brain: path.join(vin, 'Brain'), today: TODAY });
    const beside = R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, today: TODAY });
    assert(inside.before === beside.before && inside.after === beside.after && inside.notes.before.leftOut === brainNotes,
      `inside: the scores match the brain beside the vault (got ${inside.before}, ${inside.after})`);
    const unfair = R.plainCandidates(vin);
    assert(unfair.read === 30 + brainNotes, 'inside: without the brain folder named, plain search would read the brain too (what this guards)');
    // A page in the brain folder that can't be read is skipped, never counted as left out on purpose
    // (review run 1, MEDIUM).
    fs.writeFileSync(path.join(vin, 'Brain', 'Not text.md'), Buffer.from([0xff, 0xfe, 0x00, 0xc3, 0x28]));
    const withBad = R.plainCandidates(vin, path.join(vin, 'Brain'));
    assert(withBad.skipped === p.skipped + 1 && withBad.leftOut === brainNotes,
      `inside: an unreadable page in the brain folder counts as skipped (got skipped ${withBad.skipped}, left out ${withBad.leftOut})`);
    fs.rmSync(path.join(vin, 'Brain', 'Not text.md'));
    let msg = '';
    try { R.run({ questions: QUESTIONS, vault: vin, brain: vin, today: TODAY }); } catch (e) { msg = e.message; }
    assert(/brain folder is the vault itself/.test(msg), 'inside: a brain folder that is the vault refuses');
    msg = '';
    try { R.run({ questions: QUESTIONS, vault: path.join(vin, 'Brain'), brain: vin, today: TODAY }); } catch (e) { msg = e.message; }
    assert(/vault is inside the brain folder/.test(msg), 'inside: a vault inside the brain folder refuses');
    assert(cli(recall.main, ['--questions', QUESTIONS, '--vault', vin, '--brain', vin]).code === 2, 'inside: the command exits 2 for it');
  }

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
  assert(reason('Archive/Boat/Binary.md') === 'not-utf8', 'a note that isn\'t UTF-8 text is listed as not-utf8');
  // A note over the size limit and a link named .md are listed with their own reason, never read.
  const big = copyBrain();
  write(big, 'Archive/Boat/Huge.md', 'x'.repeat(F.MAX_NOTE_BYTES + 1));
  let linked = false;
  try { fs.symlinkSync(path.join(BRAIN, 'Core', 'Who Blue is.md'), path.join(big, 'Archive', 'Boat', 'Link.md')); linked = true; } catch { /* no symlink right (Windows without developer mode) */ }
  const rbig = F.checkBrain(big);
  const bigReason = (rel) => (rbig.notes.find((n) => n.rel === rel) || {}).reason;
  assert(bigReason('Archive/Boat/Huge.md') === 'too-large', 'a note over 1 MB is listed as too-large');
  if (linked) assert(bigReason('Archive/Boat/Link.md') === 'is-a-link' && rbig.read === 8, 'a link named .md is counted and listed as is-a-link, not followed');
  else process.stdout.write('  - skipped: links can\'t be made here\n');
  // A note in Unfiled/ without an unfiled reason, and a pass note outside Unfiled/, are listed.
  write(b, 'Unfiled/No reason.md', note({ type: 'brain-note', tier: 'archive', topic: 'Boat' }, fact));
  write(b, 'Archive/Boat/Unfiled here.md', note({ type: 'brain-note', unfiled: 'no-date' }, ''));
  write(b, 'Archive/Boat/No tier.md', note({ type: 'brain-note', topic: 'Boat' }, fact));
  write(b, 'Archive/Boat/Not ours.md', note({ type: 'page' }, fact));
  write(b, 'Archive/Boat/Open.md', '---\ntype: "brain-note"\n\n- [fact] never closed\n');
  write(b, 'Archive/Bad!topic/Bad topic.md', note({ type: 'brain-note', tier: 'archive', topic: 'Bad!topic' }, fact));
  const rb2 = F.checkBrain(b);
  const reason2 = (rel) => (rb2.notes.find((n) => n.rel === rel) || {}).reason;
  assert(reason2('Unfiled/No reason.md') === 'other' && reason2('Archive/Boat/Unfiled here.md') === 'wrong-folder', 'Unfiled/ holds only the pass\'s unfiled notes, and those only there');
  assert(reason2('Archive/Boat/No tier.md') === 'no-tier' && reason2('Archive/Boat/Not ours.md') === 'not-a-brain-note' && reason2('Archive/Boat/Open.md') === 'front-matter-not-closed' && reason2('Archive/Bad!topic/Bad topic.md') === 'no-topic', 'no tier, another note type, open front matter and a bad topic name each have their reason');
  const bout = cli(check.main, [b]).out;
  assert(bout.includes('fact: no-date  Archive/Boat/Half sourced.md:10') && !bout.includes('Secret-free undated line'), 'the report gives the path and line of an incomplete fact, not its text');

  process.stdout.write('\nthe recall test\n');
  const qs = R.loadQuestions(QUESTIONS);
  assert(qs.length === 20, 'the made-up questions file has 20 questions');
  const res = R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, today: TODAY });
  assert(res.before === 17 && res.after === 20 && res.verdict === 'pass', `plain search 17, the brain 20: pass (got ${res.before}, ${res.after}, ${res.verdict})`);
  const changed = res.perQuestion.filter((x) => !x.before && x.after).map((x) => x.id).join();
  assert(changed === 'q02,q11,q18', 'plain search goes wrong only where a newer note mentions the old answer in passing');
  // Plain search breaks ties newest first, as the brain does: q06 and q15 changed too, and plain search gets them right.
  assert(['q06', 'q15'].every((id) => res.perQuestion.find((x) => x.id === id).before), 'plain search takes the newest of equal lines, so a changed fact alone doesn\'t hold it down');
  assert(res.notes.before.read === 29 && res.notes.before.skipped === 0 && res.notes.after.read === 5 && res.notes.after.skipped === 1, `the notes read and skipped are counted on each side (got ${JSON.stringify(res.notes)})`);
  assert(res.notes.before.leftOut === 0, 'a brain folder beside the vault leaves nothing out of the plain search');
  // A vault note that can't be read is counted as skipped, not passed over in silence.
  const v2 = fs.mkdtempSync(path.join(tmp, 'vault-'));
  fs.cpSync(VAULT, v2, { recursive: true });
  fs.writeFileSync(path.join(v2, 'Daily', 'Broken.md'), Buffer.from([0xff, 0xfe, 0x00]));
  const rv2 = R.run({ questions: QUESTIONS, vault: v2, brain: BRAIN, today: TODAY });
  assert(rv2.notes.before.skipped === 1 && rv2.notes.before.read === 29, 'an unreadable vault note is counted as skipped');
  // The day a fact begins counts; the day it ends doesn't.
  assert(R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, today: '2026-11-20' }).perQuestion.find((x) => x.id === 'q02').after === true, 'on the day a fact begins, it is the answer');
  assert(R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, today: '2026-11-19' }).perQuestion.find((x) => x.id === 'q02').after === false, 'the day before, the old fact is still the answer');
  // A brain whose facts lost their sources answers nothing that counts: the verdict fails.
  const nb = copyBrain();
  for (const rel of F.listNotes(nb)) {
    const f = path.join(nb, ...rel.split('/'));
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/source: [^;]+; /g, ''));
  }
  const bad = R.run({ questions: QUESTIONS, vault: VAULT, brain: nb, today: TODAY });
  assert(bad.after === 0 && bad.verdict === 'fail', 'facts without a source count for nothing, and the verdict is fail');
  // A brain whose facts cite notes that don't exist answers nothing that counts either (Codex finding on 1c1dd98).
  const ghost = copyBrain();
  for (const rel of F.listNotes(ghost)) {
    const f = path.join(ghost, ...rel.split('/'));
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/source: [^;]+;/g, 'source: [[nonexistent-source]];'));
  }
  assert(F.checkBrain(ghost).filed === 5, 'the made-up brain with ghost sources still files (the checker reads format, not links)');
  const gr = R.run({ questions: QUESTIONS, vault: VAULT, brain: ghost, today: TODAY });
  assert(gr.after === 0 && gr.verdict === 'fail' && gr.answered.after === 20, 'automatic answers citing a note that does not exist are unsourced: after is 0 and the verdict fails');
  const real = R.sourceChecker([VAULT]);
  assert(real('[[2026-11-20]]') && real('Daily/2026-11-20.md') && real('https://example.com/a') && !real('[[nonexistent-source]]') && !real(''), 'the source checker accepts a vault note link, a path and a URL, and refuses a missing note');
  // An ended fact is not today's answer, but it was before it ended.
  const early = R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, today: '2026-10-01' });
  assert(early.perQuestion.find((x) => x.id === 'q02').after === false, 'on a day before the change, the brain gives the old fact (which the key marks stale)');
  const out = cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', BRAIN, '--today', TODAY]);
  assert(out.code === 0 && out.out.includes('before (plain search): 17 of 20 right and sourced; 29 notes read, 0 skipped; 20 of 20 answered') && out.out.includes('1 brain notes are not filed') && out.out.includes('verdict: pass'), 'the command prints both counts and the verdict, and exits 0 on pass');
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
  assert(ses.answered.before === 2 && ses.notes.before === null, 'with answers files, it counts the questions answered');
  // After the pass, a fact's own source is a vault note: it counts.
  fs.writeFileSync(aAfter, JSON.stringify({ q02: { answer: 'Pier 7', source: '[[2026-11-20]]' } }));
  assert(R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, answersBefore: aBefore, answersAfter: aAfter, today: TODAY }).after === 1, 'an after answer citing the vault note its fact came from counts');
  // A file keyed wrong is refused, not scored 0.
  const wrong = path.join(tmp, 'wrong.json');
  fs.writeFileSync(wrong, JSON.stringify({ 'question-1': { answer: 'Pier 7', source: '[[2026-11-20]]' } }));
  const wr = cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', BRAIN, '--answers-after', wrong]);
  assert(wr.code === 2 && wr.err.includes('wrong.json') && wr.err.includes('not question ids'), 'an answers file with keys that are not question ids exits 2 and names the file');
  // Nothing right on either side is a fail, not a pass.
  fs.writeFileSync(aBefore, '{}');
  fs.writeFileSync(aAfter, '{}');
  assert(R.run({ questions: QUESTIONS, vault: VAULT, brain: BRAIN, answersBefore: aBefore, answersAfter: aAfter }).verdict === 'fail', '0 against 0 is a fail');

  process.stdout.write('\nthe questions file is checked\n');
  const qBad = (doc) => { const f = path.join(tmp, `q-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc)); try { R.loadQuestions(f); return null; } catch (e) { return e.message; } };
  const twenty = JSON.parse(fs.readFileSync(QUESTIONS, 'utf8')).questions;
  assert(/19 questions, not 20/.test(qBad({ questions: twenty.slice(1) })), 'a file without exactly 20 questions is refused');
  assert(/used twice/.test(qBad({ questions: twenty.map((q, i) => Object.assign({}, q, { id: i < 2 ? 'same' : q.id })) })), 'two questions with one id are refused');
  assert(/no search terms/.test(qBad({ questions: twenty.map((q, i) => Object.assign({}, q, i === 0 ? { terms: [] } : {})) })), 'a question with no terms is refused');
  assert(/unreadable/.test(qBad('not json')), 'a file that isn\'t JSON is refused');
  assert(/unusable "stale"/.test(qBad({ questions: twenty.map((q, i) => Object.assign({}, q, i === 0 ? { stale: '' } : {})) })) && /unusable "stale"/.test(qBad({ questions: twenty.map((q, i) => Object.assign({}, q, i === 0 ? { stale: null } : {})) })), 'an empty or non-text "stale" is refused');
  assert(/usable "expect"/.test(qBad({ questions: twenty.map((q, i) => Object.assign({}, q, i === 0 ? { expect: 7 } : {})) })), 'a non-text "expect" is refused');
  assert(cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', BRAIN, '--today', '2026-13-45']).code === 2, 'an impossible --today exits 2');
  assert(cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', BRAIN, '--bogus', 'x']).code === 2 && cli(recall.main, ['--questions']).code === 2, 'an unknown or empty argument exits 2');
  const js = cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', BRAIN, '--today', TODAY, '--json']);
  const jr = JSON.parse(js.out);
  assert(js.code === 0 && jr.before === 17 && jr.after === 20 && jr.perQuestion.length === 20 && secrets.every((x) => !js.out.includes(x)), '--json gives the counts and ids, and no answer');
  assert(cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT]).code === 2, 'a run without the brain folder exits 2');
  assert(cli(recall.main, ['--questions', QUESTIONS, '--vault', VAULT, '--brain', path.join(tmp, 'none')]).code === 2, 'a brain folder that doesn\'t exist exits 2');

  process.stdout.write('\nno vault note dropped: the vault compared with the brain (--vault)\n');
  // Written out here, never read from the code under test: the four made-up daily notes no brain
  // note in the fixture cites.
  const UNCITED = ['Daily/2026-10-10.md', 'Daily/2026-12-10.md', 'Daily/2026-12-14.md', 'Daily/2026-12-18.md'];
  assert(C.monthsBefore('2026-12-24', 3) === '2026-09-24' && C.monthsBefore('2026-05-31', 3) === '2026-02-28' && C.monthsBefore('2026-02-15', 3) === '2025-11-15', 'three months back is counted in calendar months, the day clamped to a shorter month');
  assert(C.targetKey('[[Daily/2026-10-10|the tenth]]') === 'daily/2026-10-10' && C.targetKey('[[2026-10-10#Morning]]') === '2026-10-10' && C.targetKey('Daily\\2026-10-10.MD') === 'daily/2026-10-10' && C.targetKey('./a.md') === 'a', 'a source names its note by link, link with folder, alias or heading, or path, in any case');
  const cov = C.checkCoverage(VAULT, BRAIN, { since: '2026-09-01' });
  assert(cov.inWindow === 29 && cov.accounted === 25 && cov.missing === 4 && JSON.stringify(cov.missingNotes) === JSON.stringify(UNCITED), 'each vault note no brain fact cites is named as missing, and only those');
  const win = C.checkCoverage(VAULT, BRAIN, { since: '2026-09-24' });
  assert(win.inWindow === 20 && win.outOfWindow === 9 && win.missing === 4, 'a note dated before the window is left out of it, and counted as left out');
  // The pass files the four: one as an Unfiled note naming its original, the rest cited by a fact.
  const full = copyBrain();
  write(full, 'Unfiled/Tenth.md', '---\ntitle: "Tenth"\ntype: "brain-note"\nunfiled: "no-source"\noriginal: "Daily/2026-10-10.md"\n---\n\n# Tenth\n');
  write(full, 'Archive/Boat/December.md', note({ title: 'December', type: 'brain-note', tier: 'archive', topic: 'Boat' },
    '- [fact] Made-up fact one (source: [[2026-12-10]]; valid_at: 2026-12-10; trust: notes)\n- [fact] Made-up fact two (source: [[Daily/2026-12-14|the fourteenth]], Daily/2026-12-18.md; valid_at: 2026-12-14; trust: notes)'));
  const all = C.checkCoverage(VAULT, full, { since: '2026-09-01' });
  assert(all.missing === 0 && all.accounted === 29, 'an Unfiled note\'s original, a link with folder and alias, and a second source path each account for their note');
  // An `original:` outside Unfiled/ doesn't count: only the pass's own unfiled notes name one.
  const stray = copyBrain();
  write(stray, 'Archive/Boat/Stray.md', note({ title: 'Stray', type: 'brain-note', tier: 'archive', topic: 'Boat', original: 'Daily/2026-10-10.md' }, '- [fact] Made-up (source: [[2026-09-01]]; valid_at: 2026-09-01; trust: notes)'));
  assert(C.checkCoverage(VAULT, stray, { since: '2026-09-01' }).missingNotes.includes('Daily/2026-10-10.md'), 'an `original:` on a filed note accounts for nothing');
  // A bare name two vault notes share points to neither; a path still does.
  const twin = fs.mkdtempSync(path.join(tmp, 'twin-'));
  write(twin, 'Work/Plan.md', '# Plan\n');
  write(twin, 'Home/Plan.md', '# Plan\n');
  write(twin, 'Loose.md', '---\ncreated: "2026-12-01"\n---\nMade-up.\n');
  write(twin, 'Undated.md', 'Made-up, with no date.\n');
  write(twin, 'Old.md', '---\ndate: "2026-01-05"\n---\nMade-up.\n');
  const tb = fs.mkdtempSync(path.join(tmp, 'twinbrain-'));
  write(tb, 'Archive/Plans/Plans.md', note({ title: 'Plans', type: 'brain-note', tier: 'archive', topic: 'Plans' }, '- [fact] Made-up (source: [[Plan]]; valid_at: 2026-12-01; trust: notes)\n- [fact] Made-up (source: Home/Plan.md; valid_at: 2026-12-01; trust: notes)'));
  const tw = C.checkCoverage(twin, tb, { since: '2026-09-24' });
  assert(JSON.stringify(tw.missingNotes) === JSON.stringify(['Loose.md', 'Undated.md', 'Work/Plan.md']), 'a shared bare name accounts for neither note; a path accounts for its own');
  assert(tw.undated === 3 && tw.outOfWindow === 1 && tw.inWindow === 4, 'a note with no date in its name or front matter stays in the window (never dropped for lack of a date); a front-matter date before it leaves it out');
  // A twin at the vault root: a bare link names neither it nor its twin; its path still names it.
  const root = fs.mkdtempSync(path.join(tmp, 'root-'));
  write(root, 'Plan.md', '# Plan\n');
  write(root, 'Work/plan.md', '# Plan\n');
  const rootB = fs.mkdtempSync(path.join(tmp, 'rootbrain-'));
  write(rootB, 'Archive/Plans/Plans.md', note({ title: 'Plans', type: 'brain-note', tier: 'archive', topic: 'Plans' }, '- [fact] Made-up (source: [[Plan]]; valid_at: 2026-12-01; trust: notes)'));
  assert(JSON.stringify(C.checkCoverage(root, rootB, { since: '2026-09-24' }).missingNotes) === JSON.stringify(['Plan.md', 'Work/plan.md']), 'a bare link shared by a root note and a twin in a folder (names differing only in case) accounts for neither');
  write(rootB, 'Archive/Plans/More.md', note({ title: 'More', type: 'brain-note', tier: 'archive', topic: 'Plans' }, '- [fact] Made-up (source: Plan.md, [[work/PLAN]]; valid_at: 2026-12-01; trust: notes)'));
  assert(C.checkCoverage(root, rootB, { since: '2026-09-24' }).missing === 0, 'a path, in any case, accounts for its own note');
  // Codex on #988: a path means the note at that path, never one of the same name in a folder.
  const one = fs.mkdtempSync(path.join(tmp, 'one-'));
  write(one, 'Work/Plan.md', '# Plan\n');
  const missingFor = (source) => {
    const b = fs.mkdtempSync(path.join(tmp, 'oneb-'));
    write(b, 'Archive/Plans/Plans.md', note({ title: 'Plans', type: 'brain-note', tier: 'archive', topic: 'Plans' }, `- [fact] Made-up (source: ${source}; valid_at: 2026-12-01; trust: notes)`));
    return C.checkCoverage(one, b, { since: '2026-09-24' }).missing;
  };
  assert(missingFor('Plan.md') === 1 && missingFor('[[Plan.md]]') === 0 && missingFor('[[Plan]]') === 0 && missingFor('Work/Plan.md') === 0, 'a path at the vault\'s top does not account for a note of that name in a folder; a link by its unique name, or its own path, does');
  assert(missingFor('[[Plan|this/that]]') === 0 && missingFor('[[Plan#a/b]]') === 0, 'a slash in a link\'s alias or heading does not make it a path');
  const orig = fs.mkdtempSync(path.join(tmp, 'orig-'));
  write(orig, 'Unfiled/Plan.md', '---\ntitle: "Plan"\ntype: "brain-note"\nunfiled: "no-source"\noriginal: "Plan.md"\n---\n\n# Plan\n');
  assert(C.checkCoverage(one, orig, { since: '2026-09-24' }).missing === 1, 'an `original:` path at the top does not account for it either');
  // Codex on #988: only the pass's own notes account for one. A page Blue kept in the brain folder does not.
  const own = fs.mkdtempSync(path.join(tmp, 'own-'));
  const line = '- [fact] Made-up (source: [[Plan]]; valid_at: 2026-12-01; trust: notes)\n';
  write(own, 'My page.md', line);
  write(own, 'Archive/Other.md', note({ title: 'Other', type: 'journal' }, line));
  write(own, 'Unfiled/Other.md', '---\ntitle: "Other"\noriginal: "Work/Plan.md"\n---\n');
  assert(C.checkCoverage(one, own, { since: '2026-09-24' }).missing === 1, 'a page that is not a brain note accounts for nothing');
  assert(cli(check.main, [own, '--vault', one, '--since', '2026-09-24']).out.includes('missing: Work/Plan.md'), 'and the command names the note it would have hidden');
  // A brain kept inside the vault is not counted as vault notes.
  const inner = fs.mkdtempSync(path.join(tmp, 'inner-'));
  fs.cpSync(VAULT, inner, { recursive: true });
  fs.cpSync(full, path.join(inner, 'Brain'), { recursive: true });
  const ic = C.checkCoverage(inner, path.join(inner, 'Brain'), { since: '2026-09-01' });
  assert(ic.inWindow === 29 && ic.missing === 0, 'a brain folder inside the vault is left out of the vault\'s notes');
  // Worker D's last look on #988 (2026-12-28): a page of Blue's own in a brain folder inside the vault is a vault note too.
  write(inner, 'Brain/2026-12-20 idea.md', 'A made-up idea.\n');
  const mine = C.checkCoverage(inner, path.join(inner, 'Brain'), { since: '2026-09-01' });
  assert(mine.inWindow === 30 && JSON.stringify(mine.missingNotes) === JSON.stringify(['Brain/2026-12-20 idea.md']), 'a page of Blue\'s own inside the brain folder is named as missing until the brain cites it');
  write(inner, 'Brain/Archive/Boat/Idea.md', note({ title: 'Idea', type: 'brain-note', tier: 'archive', topic: 'Boat' }, '- [fact] Made-up (source: [[2026-12-20 idea]]; valid_at: 2026-12-20; trust: notes)'));
  assert(C.checkCoverage(inner, path.join(inner, 'Brain'), { since: '2026-09-01' }).missing === 0, 'and is accounted for once a brain note cites it');
  assert(C.checkCoverage(VAULT, own, { since: '2026-09-01' }).inWindow === 29, 'a brain folder outside the vault adds no notes to the vault');
  // A wrong folder is refused, never "missing 0".
  const same = cli(check.main, [BRAIN, '--vault', BRAIN]);
  assert(same.code === 2 && same.out === '' && same.err.includes('the brain folder is the vault itself'), '--vault set to the brain folder itself exits 2 and says why');
  const within = cli(check.main, [inner, '--vault', path.join(inner, 'Daily')]);
  assert(within.code === 2 && within.out === '' && within.err.includes('the vault is inside the brain folder'), 'a vault inside the brain folder exits 2 and says why');
  // An older note changed since the window's first day is named, but is not a failure.
  const aged = fs.mkdtempSync(path.join(tmp, 'aged-'));
  const stamp = (rel, day) => { write(aged, rel, 'Made-up.\n'); fs.utimesSync(path.join(aged, rel), new Date(`${day}T12:00:00Z`), new Date(`${day}T12:00:00Z`)); };
  stamp('2026-01-05 kept.md', '2026-01-05'); stamp('2026-01-06 edited.md', '2026-12-20'); stamp('2026-01-07 cited.md', '2026-12-20');
  const agedB = fs.mkdtempSync(path.join(tmp, 'agedbrain-'));
  write(agedB, 'Archive/Boat/Boat.md', note({ title: 'Boat', type: 'brain-note', tier: 'archive', topic: 'Boat' }, '- [fact] Made-up (source: [[2026-01-07 cited]]; valid_at: 2026-01-07; trust: notes)'));
  const ag = C.checkCoverage(aged, agedB, { since: '2026-09-24' });
  assert(ag.outOfWindow === 3 && ag.missing === 0 && JSON.stringify(ag.olderChangedNotes) === JSON.stringify(['2026-01-06 edited.md']), 'an older note whose file changed since, and that nothing cites, is named apart');
  const agc = cli(check.main, [agedB, '--vault', aged, '--since', '2026-09-24']);
  assert(agc.code === 0 && agc.out.includes('3 older left out, 1 of them changed since') && agc.out.includes('older, changed since 2026-09-24 (not a failure): 2026-01-06 edited.md'), 'the command lists it and still exits 0');
  const agj = JSON.parse(cli(check.main, [agedB, '--vault', aged, '--since', '2026-09-24', '--json']).out);
  assert(agj.vault.olderChanged === 1 && agj.vault.olderChangedNotes.length === 1, '--json carries it too');
  // Review run 4 on #988: --only limits what is checked and printed; paths and unique names still come from the whole vault.
  const only = C.checkCoverage(VAULT, full, { since: '2026-09-01', only: ['Daily'] });
  const inDaily = F.listNotes(VAULT).filter((n) => n.startsWith('Daily/')).length;
  assert(only.missing === 0 && only.inWindow === inDaily && only.notChecked === 29 - inDaily, 'with --only, notes cited or named by their path from the vault\'s top still count as kept, and the rest are counted as not checked');
  const plans = C.checkCoverage(twin, tb, { since: '2026-09-24', only: ['work\\'] });
  assert(JSON.stringify(plans.missingNotes) === JSON.stringify(['Work/Plan.md']) && plans.inWindow === 1, 'a name shared with a note outside --only still accounts for neither; only that folder\'s notes are printed');
  const two = C.checkCoverage(twin, tb, { since: '2026-09-24', only: ['Work', 'Home'] });
  assert(two.inWindow === 2 && two.missing === 1, '--only takes more than one folder');
  fs.rmSync(path.join(inner, 'Brain', 'Archive', 'Boat', 'Idea.md'));
  assert(JSON.stringify(C.checkCoverage(inner, path.join(inner, 'Brain'), { since: '2026-09-01', only: ['Daily'] }).missingNotes) === JSON.stringify(['Brain/2026-12-20 idea.md']), 'a page of Blue\'s own in the brain folder is checked whatever --only says');
  const oc = cli(check.main, [tb, '--vault', twin, '--since', '2026-09-24', '--only', 'Work', '--only', 'Home']);
  assert(oc.code === 1 && oc.out.includes('missing: Work/Plan.md') && !oc.out.includes('Loose.md') && oc.out.includes('3 outside --only not checked'), 'the command takes --only twice and names nothing outside those folders');
  for (const bad of ['None', '..', '.', 'Wor']) {
    const b = cli(check.main, [tb, '--vault', twin, '--only', bad]);
    assert(b.code === 2 && b.out === '' && b.err.includes('no note in the folder given to --only'), `--only ${bad}, which holds no note, exits 2, never "missing 0"`);
  }
  assert(cli(check.main, [BRAIN, '--only', 'Daily']).code === 2 && cli(check.main, [BRAIN, '--vault', VAULT, '--only']).code === 2, '--only without --vault, or without a folder, exits 2');
  // A comma in a path, and an accent stored as one character or as two, still find their note.
  const odd = fs.mkdtempSync(path.join(tmp, 'odd-'));
  write(odd, 'Work/Boat, engine.md', 'Made-up.\n');
  write(odd, 'Work/Cafe\u0301.md', 'Made-up.\n');
  const oddB = fs.mkdtempSync(path.join(tmp, 'oddbrain-'));
  write(oddB, 'Archive/Boat/Boat.md', note({ title: 'Boat', type: 'brain-note', tier: 'archive', topic: 'Boat' }, '- [fact] Made-up (source: Work/Boat, engine.md; valid_at: 2026-12-01; trust: notes)\n- [fact] Made-up (source: [[Caf\u00e9]]; valid_at: 2026-12-01; trust: notes)'));
  assert(C.checkCoverage(odd, oddB, { since: '2026-09-24' }).missing === 0, 'a source path with a comma in it, and an accent stored another way, account for their notes');
  // Codex on #988: a path with a comma is one source, so it can't account for the notes its pieces name.
  write(odd, 'Work/Boat.md', 'Made-up.\n');
  write(odd, 'engine.md', 'Made-up.\n');
  assert(JSON.stringify(C.checkCoverage(odd, oddB, { since: '2026-09-24' }).missingNotes.sort()) === JSON.stringify(['Work/Boat.md', 'engine.md']), 'a path with a comma accounts for its own note only, never for notes named like its pieces');
  fs.rmSync(path.join(odd, 'Work', 'Boat, engine.md'));
  assert(C.checkCoverage(odd, oddB, { since: '2026-09-24' }).missing === 0, 'where no note has the whole path, the commas split a list of sources');
  assert(JSON.stringify(C.splitSources('[[a, b]], c.md, [[d]]')) === JSON.stringify(['[[a, b]]', ' c.md', ' [[d]]']) && JSON.stringify(C.splitSources('[[a, b')) === JSON.stringify(['[[a', ' b']), 'a comma inside a link does not split it; one in a link never closed does');
  const cm = fs.mkdtempSync(path.join(tmp, 'comma-'));
  write(cm, 'Boat, engine.md', 'Made-up.\n'); write(cm, 'Work/Boat, engine.md', 'Made-up.\n');
  const cmB = fs.mkdtempSync(path.join(tmp, 'commabrain-'));
  write(cmB, 'Archive/Boat/Boat.md', note({ title: 'Boat', type: 'brain-note', tier: 'archive', topic: 'Boat' }, '- [fact] Made-up (source: [[Boat, engine]]; valid_at: 2026-12-01; trust: notes)'));
  assert(C.checkCoverage(cm, cmB, { since: '2026-09-24' }).missing === 2, 'a bare link with a comma, shared by two notes, still accounts for neither');
  // Codex on #988 (2026-12-28): a web address with a comma, or an example fact in the front matter, accounts for no note.
  const web = fs.mkdtempSync(path.join(tmp, 'web-'));
  write(web, 'engine.md', 'Made-up.\n');
  const webB = fs.mkdtempSync(path.join(tmp, 'webbrain-'));
  const webFact = (source, extra = '') => write(webB, 'Core/Me.md', `---\ntitle: "Me"\ntype: "brain-note"\ntier: "core"\n${extra}---\n\n- [fact] Made-up (source: ${source}; valid_at: 2026-12-01; trust: notes)\n`);
  const webMissing = () => C.checkCoverage(web, webB, { since: '2026-09-24' }).missing;
  for (const source of ['https://example.com/search?q=boat,engine.md', '[[Other]],HTTPS://example.com/a,engine.md,b']) {
    webFact(source);
    assert(webMissing() === 1, `a piece of a web address accounts for no note: ${source}`);
  }
  for (const source of ['https://example.com/a,b, engine.md', 'https://example.com/a,[[engine]]', 'engine.md,https://example.com/a,b', 'https://example.com/a , engine.md']) {
    webFact(source);
    assert(webMissing() === 0, `a note listed beside a web address still counts: ${source}`);
  }
  webFact('https://example.com', 'description: |\n  - [fact] An example (source: engine.md; valid_at: 2026-12-01; trust: notes)\n');
  assert(webMissing() === 1, 'an example fact inside the front matter accounts for no note');
  // A list of plain paths was slow with the first split (2.6 s for 40,000, growing with the square); links never closed are this one's own worst case.
  const took = (s) => { const t0 = process.hrtime.bigint(); C.splitSources(s); return Number(process.hrtime.bigint() - t0) / 1e6; };
  assert(took('a.md,'.repeat(200000)) < 1500 && took('[[x,'.repeat(200000)) < 1500 && took('a://b,'.repeat(200000)) < 1500 && took('a://b, '.repeat(200000)) < 1500 && took('a'.repeat(1000000)) < 1500 && took(`a://${','.repeat(1000000)}`) < 1500 && took(`a://${' '.repeat(1000000)}`) < 1500, 'a source of 200,000 commas, of 200,000 links never closed, or of as many web addresses, is split in one pass');
  // A vault note that can't be read as text is still checked by name, and counted as unreadable.
  const badV = fs.mkdtempSync(path.join(tmp, 'bad-'));
  fs.writeFileSync(path.join(badV, 'Broken.md'), Buffer.from([0xff, 0xfe, 0x00]));
  fs.writeFileSync(path.join(badV, '2026-12-02.md'), Buffer.from([0xff, 0xfe, 0x00]));
  const bb = fs.mkdtempSync(path.join(tmp, 'badbrain-'));
  write(bb, 'Archive/Misc/Misc.md', note({ title: 'Misc', type: 'brain-note', tier: 'archive', topic: 'Misc' }, '- [fact] Made-up (source: [[Broken]]; valid_at: 2026-12-01; trust: notes)'));
  const bc = C.checkCoverage(badV, bb, { since: '2026-09-24' });
  assert(bc.inWindow === 2 && bc.unreadable === 2 && bc.undated === 1 && JSON.stringify(bc.missingNotes) === JSON.stringify(['2026-12-02.md']), 'an unreadable vault note stays in the window, is counted as unreadable, and is missing unless cited');
  // Worker C's last look on #988 (2026-12-28), case 1: the brain's own note of that name makes a bare link unsure.
  for (const inside of [true, false]) {
    const ev = fs.mkdtempSync(path.join(tmp, 'engine-'));
    write(ev, 'Work/Engine.md', 'Made-up.\n');
    const eb = inside ? path.join(ev, 'Brain') : fs.mkdtempSync(path.join(tmp, 'enginebrain-'));
    const cite = (source) => write(eb, 'Core/Me.md', note({ title: 'Me', type: 'brain-note', tier: 'core' }, `- [fact] Made-up (source: ${source}; valid_at: 2026-12-01; trust: notes)`));
    cite('[[Engine]]');
    assert(C.checkCoverage(ev, eb, { since: '2026-09-24' }).missing === 0, `brain ${inside ? 'inside' : 'outside'} the vault: a bare link names the one note of that name`);
    write(eb, 'Archive/Boat/Engine.md', note({ title: 'Engine', type: 'brain-note', tier: 'archive', topic: 'Boat' }, '- [fact] Made-up (source: https://example.com; valid_at: 2026-12-01; trust: notes)'));
    assert(JSON.stringify(C.checkCoverage(ev, eb, { since: '2026-09-24' }).missingNotes) === JSON.stringify(['Work/Engine.md']), 'and no longer does once the brain has its own note of that name');
    cite('[[Work/Engine]]');
    assert(C.checkCoverage(ev, eb, { since: '2026-09-24' }).missing === 0, 'its path still does');
  }
  // Case 2: what is never read is named, and fails the run unless it is hidden from Obsidian too.
  const over = fs.mkdtempSync(path.join(tmp, 'over-'));
  const overB = fs.mkdtempSync(path.join(tmp, 'overbrain-'));
  write(over, 'Work/Plan.md', 'Made-up.\n');
  write(overB, 'Core/Me.md', note({ title: 'Me', type: 'brain-note', tier: 'core' }, '- [fact] Made-up (source: [[Plan]]; valid_at: 2026-12-01; trust: notes)'));
  write(over, '.obsidian/x.md', 'x\n'); write(over, '.trash/gone.md', 'x\n'); write(over, '.git/x.md', 'x\n'); write(over, '.empty/x.txt', 'x\n'); write(over, 'Work/photo.png', 'x');
  const quiet = cli(check.main, [overB, '--vault', over, '--since', '2026-09-24']);
  assert(quiet.code === 0 && !quiet.out.includes('looked into') && !quiet.out.includes('hidden'), "Obsidian's and git's own folders, a hidden folder with no note and a picture are not named");
  write(over, '.private/deep/note.md', 'Made-up.\n');
  const hid = cli(check.main, [overB, '--vault', over, '--since', '2026-09-24']);
  assert(hid.code === 0 && hid.out.includes('; 1 hidden)') && hid.out.includes('hidden, not looked into (not a failure): .private\n'), 'a hidden folder that holds a note is named, and is not a failure');
  write(over, 'Work/Old.markdown', 'Made-up.\n');
  const away = fs.mkdtempSync(path.join(tmp, 'linked-'));
  write(away, 'Secret.md', 'Made-up.\n');
  fs.symlinkSync(away, path.join(over, 'Linked'), 'junction');
  const gone = fs.mkdtempSync(path.join(tmp, 'gone-'));
  fs.symlinkSync(gone, path.join(over, 'Gone'), 'junction');
  fs.rmdirSync(gone);
  const sk = cli(check.main, [overB, '--vault', over, '--since', '2026-09-24']);
  assert(sk.code === 1 && sk.out.includes('missing 0') && sk.out.includes('; 3 not looked into') && sk.out.includes('not looked into: Linked (a linked folder)\n') && sk.out.includes("not looked into: Gone (a link that can't be followed)\n") && sk.out.includes('not looked into: Work/Old.markdown (a .markdown file)\n'), 'a linked folder, a broken link and a .markdown file are each named, and the run exits 1');
  assert(!sk.out.includes('Secret'), 'a linked folder is never read');
  const skj = JSON.parse(cli(check.main, [overB, '--vault', over, '--since', '2026-09-24', '--json']).out);
  assert(skj.vault.skipped === 3 && skj.vault.skippedItems.length === 3 && skj.vault.hidden === 1 && skj.vault.hiddenItems[0] === '.private', '--json carries them');
  const skc = cli(check.main, [overB, '--vault', over, '--since', '2026-09-24', '--counts']);
  assert(skc.code === 1 && skc.out.includes('; 3 not looked into') && !skc.out.includes('Linked'), '--counts gives their number without a path');
  const sko = cli(check.main, [overB, '--vault', over, '--since', '2026-09-24', '--only', 'Work']);
  assert(sko.code === 1 && sko.out.includes('; 2 outside --only not checked; 1 not looked into') && !sko.out.includes('Linked') && !sko.out.includes('.private'), '--only names nothing outside its folder');
  // Case 3: a vault folder with no note is refused, never "missing 0".
  const none = fs.mkdtempSync(path.join(tmp, 'none-'));
  const onlyBrain = fs.mkdtempSync(path.join(tmp, 'onlybrain-'));
  fs.cpSync(overB, path.join(onlyBrain, 'Brain'), { recursive: true });
  for (const [b, v, what] of [[overB, none, 'an empty vault folder'], [path.join(onlyBrain, 'Brain'), onlyBrain, 'a vault folder that holds only the brain']]) {
    const e = cli(check.main, [b, '--vault', v]);
    assert(e.code === 2 && e.out === '' && e.err.includes('the vault folder holds no note'), `${what} exits 2 and says why`);
  }
  // The exit code follows the vault check alone: a brain clean on its own fails on a missing note, and passes once every note is kept.
  const cleanB = copyBrain();
  fs.rmSync(path.join(cleanB, 'Unfiled'), { recursive: true, force: true });
  assert(cli(check.main, [cleanB]).code === 0, 'the brain without its unfiled note passes the checker alone');
  const m1 = cli(check.main, [cleanB, '--vault', VAULT, '--since', '2026-09-01']);
  assert(m1.code === 1 && m1.out.includes('missing 4'), 'missing vault notes alone make the run exit 1');
  write(cleanB, 'Archive/Boat/December.md', note({ title: 'December', type: 'brain-note', tier: 'archive', topic: 'Boat' },
    '- [fact] Made-up one (source: [[2026-12-10]], [[2026-10-10]]; valid_at: 2026-12-10; trust: notes)\n- [fact] Made-up two (source: [[Daily/2026-12-14]], Daily/2026-12-18.md; valid_at: 2026-12-14; trust: notes)'));
  const m0 = cli(check.main, [cleanB, '--vault', VAULT, '--since', '2026-09-01']);
  assert(m0.code === 0 && m0.out.includes('missing 0'), 'with every vault note kept, the run exits 0');
  // The command: counts, each missing path, exit 1; never a note's text.
  const c1 = cli(check.main, [BRAIN, '--vault', VAULT, '--since', '2026-09-01']);
  assert(c1.code === 1 && c1.out.includes('vault since 2026-09-01: 29 notes, accounted 25, missing 4') && UNCITED.every((r) => c1.out.includes(`missing: ${r}`)), 'brain-check --vault prints the counts and each missing note, and exits 1');
  assert(!c1.out.includes('Coastway') && !c1.out.includes('outboard'), 'it prints no note\'s text');
  const c2 = cli(check.main, [full, '--vault', VAULT, '--today', '2026-12-24', '--counts']);
  assert(c2.out.includes('vault since 2026-09-24: 20 notes, accounted 20, missing 0') && !c2.out.includes('missing:'), '--today sets the 3-month window; --counts prints only the counts');
  const c3 = cli(check.main, [full, '--vault', VAULT, '--since', '2026-09-01', '--json']);
  const j3 = JSON.parse(c3.out);
  assert(j3.vault && j3.vault.missing === 0 && Array.isArray(j3.vault.missingNotes), '--json carries the vault counts');
  assert(cli(check.main, [BRAIN, '--since', '2026-09-01']).code === 2, '--since without --vault exits 2');
  assert(cli(check.main, [BRAIN, '--vault', VAULT, '--since', '2026-13-01']).code === 2, 'a --since that isn\'t a date exits 2');
  assert(cli(check.main, [BRAIN, '--vault']).code === 2, '--vault with no folder exits 2');
  assert(cli(check.main, [BRAIN, '--vault', path.join(tmp, 'none')]).code === 2, 'a vault folder that doesn\'t exist exits 2');

  process.stdout.write('\nthe format note\n');
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'BRAIN-FORMAT.md'), 'utf8');
  assert(/## What S89 still needs after this[\s\S]*--vault/.test(doc), "the pass's to-do list asks for the vault check");
  for (const word of [...F.TRUST_TIERS, ...F.UNFILED_REASONS, ...F.READ_FAILURES, 'valid_at', 'invalid_at', 'Brain/Core/', 'Brain/Archive/<topic>/', 'Brain/Unfiled/', 'original:', '--vault']) {
    assert(doc.includes(word), `docs/BRAIN-FORMAT.md names ${word}`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

process.stdout.write(`\nbrain-structure: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
