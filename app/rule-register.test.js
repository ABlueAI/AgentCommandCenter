'use strict';
// Run: node app/rule-register.test.js
//
// R6: docs/RULE-REGISTER.md is one table of every rule in AGENTS.md with what enforces it. This
// fails when a rule in AGENTS.md has no row (so none is dropped without anyone seeing), when a row's
// anchor is no longer word for word in its section, when a hard rule has no row or no program
// guard and isn't on pr-reviewer's checklist, when a gate card is over 6 rules or 150 words, or
// when a named test file doesn't exist.

const fs = require('fs');
const path = require('path');

const repoRoot = path.join(__dirname, '..');
const reg = require(path.join(repoRoot, '.claude', 'hooks', 'rule-register.js'));

let passed = 0; let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; } else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const agents = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
const registerText = fs.readFileSync(path.join(repoRoot, reg.REGISTER_PATH), 'utf8');
const reviewer = fs.readFileSync(path.join(repoRoot, '.claude', 'agents', 'pr-reviewer.md'), 'utf8');
const { rules, cards } = reg.parseRegister(registerText);
const sections = reg.sections(agents);
const ACTIONS = new Set(['any', 'session', 'build', 'browse', 'merge', 'settings', 'review', 'message', 'write',
  'push', 'pr-create', 'pr-ready', 'comment', 'edit-rules', 'edit-plan', 'edit-decisions', 'edit-checklist']);

console.log('rule register: every AGENTS.md rule has a row');
{
  const have = new Map([...rules.values()].map((r) => [`${r.section}::${r.anchor}`, r.id]));
  const items = reg.listItems(agents);
  const missing = items.filter((it) => !have.has(`${it.section}::${it.anchor}`));
  assert(items.length >= 100, `AGENTS.md's rule items were found (${items.length})`);
  assert(!missing.length, 'every list item and bold-led paragraph in a rule section has a register row'
    + (missing.length ? `; missing: ${missing.map((m) => `line ${m.line} "${m.anchor}"`).join('; ')}` : ''));
}

console.log('rule register: every row resolves');
{
  const bad = [];
  for (const r of rules.values()) {
    const text = sections.get(r.section);
    if (!text) bad.push(`${r.id}: no section "${r.section}"`);
    else if (!reg.norm(text).includes(reg.norm(r.anchor))) bad.push(`${r.id}: anchor not found in "${r.section}"`);
    for (const a of r.applies) if (!ACTIONS.has(a)) bad.push(`${r.id}: unknown action "${a}"`);
    if (!r.short || !r.enforcedBy) bad.push(`${r.id}: empty short form or enforcer`);
    for (const m of r.enforcedBy.matchAll(/test:([^\s;)]+)/g)) {
      if (!fs.existsSync(path.join(repoRoot, m[1]))) bad.push(`${r.id}: test file ${m[1]} doesn't exist`);
    }
  }
  assert(!bad.length, 'every anchor is word for word in its section, every action is known, every named test exists' + (bad.length ? `: ${bad.join('; ')}` : ''));
  assert(rules.size >= 120, `the register has a row per rule (${rules.size})`);
}

console.log('rule register: hard rules');
{
  for (let n = 1; n <= 9; n++) {
    const r = rules.get(`HR-${n}`);
    assert(r && r.section === 'Hard rules (never broken)' && r.anchor.startsWith(`${n}.`) === false && reg.norm(sections.get(r.section)).includes(`${n}. ${r.anchor}`),
      `hard rule ${n} has a row anchored on its own item`);
  }
  const guardTable = registerText.split('## Hard rules: which have a program guard')[1].split('\n## ')[0];
  const table = guardTable.split('\n').filter((l) => /^\| HR-\d /.test(l));
  assert(table.length === 9, 'the hard-rule guard table has one line per hard rule');
  for (const line of table) {
    const id = /HR-\d/.exec(line)[0];
    const guard = line.split('|')[2].trim();
    const gap = line.split('|')[3].trim();
    assert(/^(Yes|Partly|No)\b/.test(guard), `${id} says whether it has a program guard`);
    if (!/^Yes\b/.test(guard) || gap !== 'none') {
      assert(reviewer.includes(`${id},`), `${id}'s unguarded part is on pr-reviewer's checklist`);
    }
    if (/^(Yes|Partly)\b/.test(guard) && /rule-gate/.test(guard)) {
      assert(/rule-gate/.test(rules.get(id).enforcedBy), `${id}'s register row names the rule gate`);
    }
  }
  assert(reviewer.includes('docs/RULE-REGISTER.md') && reviewer.includes('(GD-1)'), 'pr-reviewer checks that rule changes update the register');
}

console.log('rule register: gate cards');
{
  for (const action of ['push', 'pr-create', 'pr-ready', 'comment', 'edit-rules', 'edit-plan', 'edit-decisions', 'edit-checklist']) {
    let card = null; let err = null;
    try { card = reg.cardText({ rules, cards }, action); } catch (e) { err = e; }
    assert(card && card.ids.length <= reg.MAX_CARD_RULES && reg.words(card.lines.join(' ')).length <= reg.MAX_CARD_WORDS,
      `the ${action} card exists and is at most 6 rules and 150 words${err ? ` (${err.message})` : ''}`);
  }
  for (const [action, ids] of cards) {
    const off = ids.filter((id) => !rules.get(id).applies.some((a) => a === action || a === 'any'));
    assert(!off.length, `the ${action} card names only rules whose "Applies to" includes it${off.length ? ` (not: ${off.join(', ')})` : ''}`);
  }
}

console.log('rule register: breaks visibly');
{
  const parseError = (text) => { try { reg.parseRegister(text); } catch (e) { return e.message; } return ''; };
  assert(/HR-1 is listed twice/.test(parseError(registerText.replace('| HR-2 |', '| HR-1 |'))), 'a duplicate rule ID is refused');
  assert(/names unknown rule ZZ-9/.test(parseError(registerText.replace('| push | HR-2,', '| push | ZZ-9, HR-2,'))),
    'a gate card naming an unknown rule is refused');
  assert(/gate card "push" names no rules/.test(parseError(registerText.replace(/^\| push \|.*$/m, '| push |  |'))),
    'a gate card naming no rules is refused (the gate would show nothing)');
  const pushRow = /^\| push \|.*$/m.exec(registerText)[0];
  assert(/gate card "push" is listed twice/.test(parseError(registerText.replace(pushRow, `${pushRow}\n${pushRow.replace('RL-12', 'HR-2')}`))),
    'a gate card listed twice is refused (the second would replace the first)');
  const cut = agents.replace(/^- Fenced agent roles never get email.*$/m, '- Fenced agent roles may have anything.');
  const items = reg.listItems(cut);
  const have = new Set([...rules.values()].map((r) => `${r.section}::${r.anchor}`));
  assert(items.some((it) => !have.has(`${it.section}::${it.anchor}`)), 'a rule reworded in AGENTS.md without its row is caught');
}

console.log('rule register: Windows line endings');
{
  const crlf = (t) => t.replace(/\r?\n/g, '\r\n');
  let parsed = null;
  try { parsed = reg.parseRegister(crlf(registerText)); } catch { parsed = null; }
  assert(parsed && parsed.rules.size === rules.size && parsed.cards.size === cards.size, 'the register parses the same with CRLF line endings');
  assert(reg.listItems(crlf(agents)).length === reg.listItems(agents).length, 'AGENTS.md\'s items are found the same with CRLF line endings');
  assert(reg.sections(crlf(agents)).size === sections.size, 'AGENTS.md\'s sections are found the same with CRLF line endings');
}

console.log(`rule-register: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
