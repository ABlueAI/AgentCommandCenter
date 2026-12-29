'use strict';
// Run: node app/composer/lane-pr-recheck.test.js
// S80 part 3 (AGENTS.md "Merge order", "Who waits"): the merge-order check once more, right after the app
// marked a lane's PR ready, with a stand-in GitHub, gate and reader. No network.

const { createRecheck, BACK, READS } = require('./lane-pr-recheck');
const { LOOK } = require('./lane-pr-mark-ready');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const HEAD = 'a'.repeat(40), OTHER = 'b'.repeat(40), MAIN = 'c'.repeat(40);
const lane = { pr_number: 7, branch: 'claude/lane' };
const order = (over = {}) => ({ state: 'clean', by: 'git', head: HEAD, main: MAIN, main_sha: MAIN, waits_for: [], ...over });
const waits = (...n) => order({ state: 'waits', waits_for: n.map((number) => ({ number, files: ['secret words'] })) });
const facts = (m, pr = {}) => ({ facts: { pr: { number: 7, state: 'open', draft: false, head_sha: HEAD, ...pr }, merge_order: m }, unread: [] });
const reply = (data, over = {}) => ({ status: 200, headers: new Headers(), message: '', data, ...over });
const pull = (over = {}) => reply({ data: { repository: { pullRequest: { id: 'PR_7', number: 7, state: 'OPEN', isDraft: false, headRefOid: HEAD, updatedAt: 'x', ...over } } } });
const back = (over = {}) => reply({ data: { convertPullRequestToDraft: { pullRequest: { id: 'PR_7', isDraft: true, headRefOid: HEAD, ...over } } } });
const err = (over) => Object.assign(new Error('secret words'), over);

async function go({ reads = [facts(waits(3))], look = pull(), write = back(), may = () => true, run, limited = { ok: false }, input } = {}) {
  const log = [];
  let n = 0;
  const give = async (a) => { const v = typeof a === 'function' ? await a() : a; if (v instanceof Error) throw v; return v; };
  const call = async (path, body) => {
    log.push(path !== '/graphql' ? `other path ${path}` : body.query === LOOK ? 'look' : body.query === BACK ? `back ${body.variables.id}` : 'something else');
    return give(body.query === LOOK ? look : write);
  };
  const gate = {
    async limited(a) { log.push(`limited ${a.status}`); return limited; },
    run: run || (async (fn) => {
      log.push('gate');
      let a;
      try { a = await fn(); } catch { return { ok: false, code: 'outcome_unknown', reason: 'no clear answer came' }; }
      if (a.status === 429) return { ok: false, code: 'rate_limited', reason: 'GitHub named a rate limit', answer: a };
      return a.status === 200 ? { ok: true, answer: a } : { ok: false, code: a.status >= 500 ? 'outcome_unknown' : 'refused_by_github', reason: `HTTP ${a.status}: secret words`, answer: a };
    }),
  };
  const recheck = createRecheck({ call, gate, read: async () => { log.push('read'); return give(reads[Math.min(n++, reads.length - 1)]); } });
  let r, threw = null;
  try { r = await recheck({ repo: 'ABlueAI/AgentCommandCenter', lane, head_sha: HEAD, may: () => { log.push('may'); return may(); }, ...input }); } catch (e) { threw = e; }
  return { r, threw, log: log.join(), wrote: log.filter((l) => l.startsWith('back')).length };
}

(async () => {
  console.log('--- who waits ---');
  let x = await go();
  assert(x.r.state === 'draft' && x.r.waits_for.join() === '3' && x.r.text === 'back to draft: it waits for #3, which became ready at the same time and conflicts with it', 'a lower number that became ready too: this PR goes back to draft and says which one it waits for');
  assert(x.log === 'read,gate,look,may,back PR_7', `in this order (${x.log})`);
  assert(/^mutation/.test(BACK) && (BACK.match(/\w+\(input/g) || []).join() === 'convertPullRequestToDraft(input', 'the one write there is puts a PR back to draft');
  x = await go({ reads: [facts(waits(9, 8))] });
  assert(x.r.state === 'kept' && x.r.before.join() === '8,9' && !x.log.includes('gate') && /must merge before #8, #9/.test(x.r.text), 'a higher number: this PR keeps its place, the other one is left alone, and the order is said');
  x = await go({ reads: [facts(waits(9, 3))] });
  assert(x.r.state === 'draft' && x.r.waits_for.join() === '3' && x.r.before.join() === '9', 'both kinds: the lower one decides');
  x = await go({ reads: [facts(order())] });
  assert(x.r.state === 'kept' && x.r.text === 'marked ready' && x.log === 'read', 'no conflict: it stays ready, and nothing is written');
  x = await go({ reads: [facts(order({ state: 'needs_main' }))] });
  assert(x.r.state === 'kept' && /conflicts with main/.test(x.r.text) && !x.wrote, 'a conflict with main alone is told; it is no reason to give up its place');

  console.log('--- the check gives no answer: it stays ready, and that is said ---');
  for (const [name, m] of [['no check', null], ['one that could not be read', order({ state: 'unread' })], ['an unknown answer', order({ state: 'maybe' })], ['a wait for nothing', waits()], ['a wait for itself', waits(7)], ['a wait for no number', order({ state: 'waits', waits_for: [{}, null] })]]) {
    x = await go({ reads: [facts(m)] });
    assert(x.r.state === 'unchecked' && !x.wrote && /no answer/.test(x.r.text), name);
  }
  x = await go({ reads: [{ facts: { pr: null, merge_order: waits(3) }, unread: [{ part: 'pr', why: 'x' }] }] });
  assert(x.r.state === 'unchecked' && x.r.unread.length === 1, 'a PR that could not be read, with the reader\'s reasons for Logs');
  x = await go({ reads: [undefined] });
  assert(x.r.state === 'unchecked', 'a reader that answers nothing');
  x = await go({ reads: [err({ code: 'ECONNRESET' })] });
  assert(x.r.state === 'unchecked' && x.log === 'read' && !/secret/.test(x.r.text), 'a read that fails, by its kind and without its words');

  console.log('--- the PR or main moves while it is read ---');
  x = await go({ reads: [err({ code: 'moved' }), facts(waits(3))] });
  assert(x.r.state === 'draft' && x.log.startsWith('read,read,gate'), 'something new on the PR (a review that starts): read again');
  x = await go({ reads: [facts(order({ main_sha: OTHER })), facts(waits(3))] });
  assert(x.r.state === 'draft', 'a check against an earlier main is not used');
  x = await go({ reads: [err({ code: 'moved' })] });
  assert(x.r.state === 'unchecked' && x.log === Array(READS).fill('read').join(), `${READS} times at most`);
  for (const [name, over] of [['a new commit', { head_sha: OTHER }], ['a draft again', { draft: true }], ['merged or closed', { state: 'merged' }]]) {
    x = await go({ reads: [facts(waits(3), over)] });
    assert(x.r.state === 'left' && x.log === 'read', `${name}: left alone`);
  }
  for (const [name, over] of [['a new commit', { headRefOid: OTHER }], ['a draft again', { isDraft: true }], ['merged', { state: 'MERGED' }]]) {
    x = await go({ look: pull(over) });
    assert(x.r.state === 'left' && !x.wrote, `${name} just before the write: left alone`);
  }

  console.log('--- the write ---');
  for (const [name, may] of [['a no', () => false], ['nothing', () => undefined], ['a fault', () => { throw new Error('secret'); }]]) {
    x = await go({ may });
    assert(x.r.state === 'refused' && !x.wrote && /still ready, though it conflicts with #3/.test(x.r.text), `may() gives ${name}: nothing is written, and the conflict is told`);
  }
  for (const [name, look] of [['no answer', err({})], ['a fault', reply({ errors: [{ type: 'FORBIDDEN' }] })], ['another PR', pull({ number: 8 })], ['no PR', reply({ data: { repository: null } })], ['HTTP 502', reply({}, { status: 502 })]]) {
    x = await go({ look });
    assert(x.r.state === 'refused' && !x.wrote && !/secret/.test(x.r.text), `the last look gives ${name}: nothing is written`);
  }
  for (const [name, write, state] of [['no answer', err({}), 'unknown'], ['HTTP 502', reply({}, { status: 502 }), 'unknown'], ['HTTP 401', reply({}, { status: 401 }), 'refused'], ['a clear no', reply({ data: null, errors: [{ type: 'FORBIDDEN' }] }), 'refused'],
    ['an unknown fault', reply({ data: null, errors: [{ type: 'INTERNAL' }] }), 'unknown'], ['one that is no draft', back({ isDraft: false }), 'unknown'], ['another PR', back({ id: 'PR_8' }), 'unknown'], ['nothing', reply({ data: {} }), 'unknown']]) {
    x = await go({ write });
    assert(x.r.state === state && x.wrote === 1 && x.r.waits_for.join() === '3' && !/secret/.test(x.r.text), `GitHub answers the write with ${name}: ${state}, and never a second try`);
  }
  x = await go({ run: async () => ({ ok: false, code: 'budget_spent', reason: 'the agent account is at 100 writes in the last hour' }) });
  assert(x.r.state === 'refused' && /at 100 writes/.test(x.r.text), 'a gate that says no: its reason');
  x = await go({ run: async () => undefined });
  assert(x.r.state === 'refused', 'a gate without an answer is no yes');
  let open, inside;
  const slow = new Promise((r) => { open = r; });
  x = await go({ look: () => slow, run: async (fn) => { inside = fn(); return { ok: false, code: 'outcome_unknown', reason: 'timeout' }; } });
  open(pull());
  await inside;
  assert(x.r.state === 'refused' && !x.wrote, 'a look that answers after the gate gave up writes nothing');

  console.log('--- a rate limit ---');
  x = await go({ reads: [err({ status: 429 })] });
  assert(x.r.state === 'unchecked' && x.log === 'read,limited 429' && /every write by Mako has stopped/.test(x.r.text), 'met by the reader: the gate is told');
  x = await go({ reads: [err({ status: 429 })], limited: null });
  assert(/not known/.test(x.r.text), 'a stop the gate didn\'t confirm is not claimed');
  for (const [name, o] of [['the last look', { look: reply({ errors: [{ type: 'RATE_LIMITED' }] }) }], ['the write', { write: reply({ errors: [{ type: 'RATE_LIMITED' }] }) }]]) {
    x = await go(o);
    assert(x.r.state === 'refused' && /rate limit/.test(x.r.text), `met by ${name}: the gate sees it`);
  }

  console.log('--- what it is given ---');
  for (const input of [{ repo: 'x' }, { repo: 'a/..' }, { lane: null }, { lane: { pr_number: '7' } }, { head_sha: 'abc' }, { may: true }]) { x = await go({ input }); assert(x.threw instanceof TypeError && !x.log, `refused before any call: ${JSON.stringify(input)}`); }
  const fn = async () => {};
  for (const missing of [{ call: 1 }, { read: null }, { gate: null }, { gate: { run: fn } }]) {
    let threw = null;
    try { createRecheck({ call: fn, read: fn, gate: { run: fn, limited: fn }, ...missing }); } catch (e) { threw = e; }
    assert(threw instanceof TypeError, `refused without ${Object.keys(missing)[0]}`);
  }
})().catch((e) => { process.stderr.write(`  ✗ FAIL: ${e.stack}\n`); failed += 1; }).finally(() => {
  console.log(`\nlane-pr-recheck: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
});
