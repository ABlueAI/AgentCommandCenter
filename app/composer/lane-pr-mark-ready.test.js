'use strict';
// Run: node app/composer/lane-pr-mark-ready.test.js
// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): marking a lane's PR ready, with a stand-in GitHub, gate,
// reader and decision. No network.

const { createMarkReady, LOOK, MARK } = require('./lane-pr-mark-ready');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const HEAD = 'a'.repeat(40), OTHER = 'b'.repeat(40);
const lane = { pr_number: 7, branch: 'claude/lane' };
const pull = (over = {}) => ({ id: 'PR_7', number: 7, state: 'OPEN', isDraft: true, headRefOid: HEAD, updatedAt: '2026-12-28T13:00:00Z', ...over });
const reply = (data, over = {}) => ({ status: 200, headers: new Headers(), message: '', data, ...over });
const shown = (p) => reply({ data: { repository: { pullRequest: p } } });
const marked = (p = {}) => reply({ data: { markPullRequestReadyForReview: { pullRequest: { id: 'PR_7', isDraft: false, headRefOid: HEAD, ...p } } } });
const LIMITS = [
  ['a 429', reply({}, { status: 429 })],
  ['a 403 with a wait', reply({}, { status: 403, headers: new Headers({ 'retry-after': '60' }) })],
  ['a 200 with the type', reply({ errors: [{ type: 'RATE_LIMITED' }] })],
  ['a 200 with only words', reply({ errors: [{ message: 'You have exceeded a secondary rate limit' }] })],
  ['a 200 with none left', reply({ errors: [{ message: 'x' }] }, { headers: new Headers({ 'x-ratelimit-remaining': '0' }) })],
];

// `looks` and `mark`: what GitHub answers, in turn; an Error is thrown, a function is called.
async function go({ looks = [shown(pull()), shown(pull())], mark = marked(), says = {}, read, run, input } = {}) {
  const log = [];
  let n = 0;
  const give = async (a) => { const v = typeof a === 'function' ? await a() : a; if (v instanceof Error) throw v; return v; };
  const call = async (path, body) => {
    log.push(body.query === LOOK ? 'look' : body.query === MARK ? `write ${body.variables.id}` : 'something else');
    if (path !== '/graphql') log.push(`other path ${path}`);
    return give(body.query === LOOK ? looks[n++] : mark);
  };
  // As #1103's gate answers: a limit or a refusal is not ok, and no answer is an outcome nobody knows.
  const gate = {
    async limited(a) { log.push(`limited ${a.status}`); },
    run: run || (async (fn) => {
      log.push('gate');
      let a;
      try { a = await fn(); } catch { return { ok: false, code: 'outcome_unknown', reason: 'no clear answer came' }; }
      if (a.status === 429 || (a.status === 403 && a.headers && a.headers.get('retry-after'))) return { ok: false, code: 'rate_limited', reason: 'GitHub named a rate limit', answer: a };
      return a.status === 200 ? { ok: true, answer: a } : { ok: false, code: a.status >= 500 ? 'outcome_unknown' : 'refused_by_github', reason: `HTTP ${a.status}`, answer: a };
    }),
  };
  const mk = createMarkReady({ call, gate,
    read: async (i) => { log.push('read'); if (read) return give(read); return { facts: { for: i.lane.pr_number, hold: i.app_hold }, unread: [] }; },
    decide: (f) => { log.push('decide'); return { number: 7, head_sha: HEAD, ready: true, already: false, checks: [{ id: 'x' }], text: 'may be marked ready', facts: f, ...says }; } });
  let r, threw = null;
  try { r = await mk({ repo: 'ABlueAI/AgentCommandCenter', lane, app_hold: false, ...input }); } catch (e) { threw = e; }
  return { r, threw, log, wrote: log.filter((l) => l.startsWith('write')).length };
}
const err = (over) => Object.assign(new Error('secret words'), over);

(async () => {
  console.log('--- the whole way ---');
  let x = await go();
  assert(x.r.state === 'ready' && x.r.text === 'marked ready' && x.r.checks.length === 1 && Array.isArray(x.r.unread), 'every condition holds: marked ready, with the checks for Logs');
  assert(x.log.join(', ') === 'look, read, decide, gate, look, write PR_7', `in this order (${x.log.join(', ')})`);
  assert(/^mutation/.test(MARK) && (MARK.match(/\w+\(input/g) || []).join() === 'markPullRequestReadyForReview(input' && /^query/.test(LOOK), 'the one write there is marks a PR ready, nothing else');

  console.log('--- it stays a draft ---');
  x = await go({ says: { ready: false, text: 'stays a draft: the labels: it carries hold' } });
  assert(x.r.state === 'draft' && x.r.text === 'stays a draft: the labels: it carries hold' && !x.log.includes('gate'), 'a condition that fails: its reason, and the gate isn\'t asked');
  for (const ready of [undefined, 1, 'yes', null]) { x = await go({ says: { ready } }); assert(x.r.state === 'draft' && !x.wrote, `only a plain true is a yes (${JSON.stringify(ready)} is not)`); }
  x = await go({ says: { ready: false, already: true, text: 'already marked ready' } });
  assert(x.r.state === 'already' && !x.log.includes('gate'), 'one that is no draft is left alone');
  for (const [name, says] of [['another commit', { head_sha: OTHER }], ['another PR', { number: 8 }], ['no commit', { head_sha: null }]]) { x = await go({ says }); assert(x.r.state === 'draft' && !x.wrote && /another commit/.test(x.r.text), `a decision about ${name} is not used`); }
  x = await go({ read: err({ code: 'moved' }) });
  assert(x.r.state === 'draft' && /changed while Mako read it/.test(x.r.text) && !x.wrote, 'a PR that moved during the read');
  x = await go({ read: err({}) });
  assert(x.r.state === 'draft' && !x.r.text.includes('secret') && !x.wrote, 'a read that fails, without its words');
  for (const [name, over] of [['a new commit', { headRefOid: OTHER }], ['a comment or a label', { updatedAt: '2026-12-28T13:00:09Z' }], ['a close', { state: 'CLOSED' }], ['someone marking it ready', { isDraft: false }]]) {
    x = await go({ looks: [shown(pull()), shown(pull(over))] });
    assert(x.r.state === 'draft' && x.r.text === 'not marked ready: the PR changed since Mako read it' && !x.wrote, `${name} between the read and the write: no write`);
  }

  console.log('--- a look that fails ---');
  const bad = [['no answer', err({ code: 'no_answer' })], ['HTTP 502', reply({}, { status: 502 })], ['an error', reply({ data: { repository: { pullRequest: pull() } }, errors: [{ type: 'FORBIDDEN', message: 'secret' }] })], ['no such PR', shown(null)], ['another shape', shown(pull({ isDraft: 'no' }))], ['another PR', shown(pull({ number: 8 }))], ['nothing', null]];
  for (const [name, a] of bad) {
    x = await go({ looks: [a] });
    const y = await go({ looks: [shown(pull()), a] });
    assert(x.r.state === 'draft' && x.log.join() === 'look' && y.r.state === 'draft' && !y.wrote && !/secret/.test(x.r.text + y.r.text), `${name}, before or in the gate: no write (${x.r.text})`);
  }

  console.log('--- a rate limit ---');
  for (const [name, a] of LIMITS) {
    x = await go({ looks: [a] });
    assert(x.r.state === 'refused' && /^look,limited \d+$/.test(x.log.join()) && /every write by Mako has stopped/.test(x.r.text), `${name} at the first look: the gate is told, and nothing more is asked`);
    x = await go({ looks: [shown(pull()), a] });
    assert(x.r.state === 'refused' && !x.wrote && /rate limit/.test(x.r.text), `${name} at the last look: the gate sees it, no write`);
    x = await go({ mark: a });
    assert(x.r.state === 'refused' && x.wrote === 1 && /rate limit/.test(x.r.text), `${name} for the write itself: the gate sees it`);
  }
  x = await go({ read: err({ status: 429, headers: null }) });
  assert(x.r.state === 'refused' && x.log.join() === 'look,read,limited 429', 'one met by the reader stops the app\'s writes too');
  x = await go({ looks: [err({ status: 403, message: 'secondary rate limit' })] });
  assert(x.r.state === 'refused' && x.log.includes('limited 403'), 'and one that is thrown');

  console.log('--- the write ---');
  x = await go({ mark: err({ code: 'no_answer' }) });
  assert(x.r.state === 'unknown' && x.wrote === 1 && /not known whether/.test(x.r.text), 'no answer: not known, and not tried again');
  x = await go({ mark: reply({}, { status: 502 }) });
  assert(x.r.state === 'unknown', 'a fault of GitHub\'s: not known');
  x = await go({ mark: reply({}, { status: 401 }) });
  assert(x.r.state === 'refused' && /HTTP 401/.test(x.r.text), 'a refusal is one');
  x = await go({ mark: reply({ data: { markPullRequestReadyForReview: null }, errors: [{ type: 'FORBIDDEN', message: 'secret words' }] }) });
  assert(x.r.state === 'refused' && x.r.text === 'not marked ready: GitHub refused it (FORBIDDEN)', 'GraphQL\'s refusal, which comes with a 200, is not a success');
  for (const [name, a] of [['still a draft', marked({ isDraft: true })], ['another PR', marked({ id: 'PR_8' })], ['no PR', reply({ data: { markPullRequestReadyForReview: { pullRequest: null } } })]]) { x = await go({ mark: a }); assert(x.r.state === 'unknown', `an answer that shows ${name} is not called ready`); }
  x = await go({ mark: marked({ headRefOid: OTHER }) });
  assert(x.r.state === 'unknown' && /new commit came in/.test(x.r.text), 'a commit that came in at that very moment is told');

  console.log('--- the gate ---');
  x = await go({ run: async () => ({ ok: false, code: 'budget_spent', reason: 'the agent account is at 100 writes in the last hour' }) });
  assert(x.r.state === 'refused' && /at 100 writes/.test(x.r.text) && !x.wrote, 'a gate that says no: its reason, no write');
  x = await go({ run: async () => undefined });
  assert(x.r.state === 'refused' && !x.wrote, 'a gate without an answer is no yes');
  let open, inside;
  const slow = new Promise((r) => { open = r; });
  x = await go({ looks: [shown(pull()), () => slow], run: async (fn) => { inside = fn(); return { ok: false, code: 'outcome_unknown', reason: 'timeout' }; } });
  open(shown(pull()));
  await inside;
  assert(x.r.state === 'refused' && !x.log.some((l) => l.startsWith('write')), 'a look that answers after the gate gave up writes nothing');

  console.log('--- what it is given ---');
  for (const input of [{ repo: 'x' }, { repo: 'a/..' }, { lane: null }, { lane: { pr_number: '7' } }]) { x = await go({ input }); assert(x.threw instanceof TypeError && !x.log.length, `refused before any call: ${JSON.stringify(input)}`); }
  const fn = async () => {};
  for (const missing of ['call', 'read', 'decide', 'gate']) {
    let threw = null;
    try { createMarkReady({ call: fn, read: fn, decide: fn, gate: { run: fn, limited: fn }, [missing]: undefined }); } catch (e) { threw = e; }
    assert(threw instanceof TypeError, `refused without ${missing}`);
  }
  let threw = null;
  try { createMarkReady({ call: fn, read: fn, decide: fn, gate: { run: fn } }); } catch (e) { threw = e; }
  assert(threw instanceof TypeError, 'and with a gate that can\'t be told of a rate limit');
})().catch((e) => { process.stderr.write(`  ✗ FAIL: ${e.stack}\n`); failed += 1; }).finally(() => {
  console.log(`\nlane-pr-mark-ready: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
});
