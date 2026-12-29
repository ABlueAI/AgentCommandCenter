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
async function go({ looks = [shown(pull()), shown(pull())], mark = marked(), says = {}, read, run, input, held = () => false, now, limited = { ok: false } } = {}) {
  const given = {};
  const log = [];
  let n = 0;
  const give = async (a) => { const v = typeof a === 'function' ? await a() : a; if (v instanceof Error) throw v; return v; };
  const call = async (path, body) => {
    if (body.query === LOOK) given.look = body.variables;
    log.push(body.query === LOOK ? 'look' : body.query === MARK ? `write ${body.variables.id}` : 'something else');
    if (path !== '/graphql') log.push(`other path ${path}`);
    return give(body.query === LOOK ? looks[n++] : mark);
  };
  // As #1103's gate answers: a limit or a refusal is not ok, and no answer is an outcome nobody knows.
  const gate = {
    async limited(a) { log.push(`limited ${a.status}`); given.limited = a; return limited; },
    run: run || (async (fn) => {
      log.push('gate');
      let a;
      try { a = await fn(); } catch { return { ok: false, code: 'outcome_unknown', reason: 'no clear answer came' }; }
      if (a.status === 429 || (a.status === 403 && a.headers && a.headers.get('retry-after'))) return { ok: false, code: 'rate_limited', reason: 'GitHub named a rate limit', answer: a };
      return a.status === 200 ? { ok: true, answer: a } : { ok: false, code: a.status >= 500 ? 'outcome_unknown' : 'refused_by_github', reason: `HTTP ${a.status}: ${a.message}`, answer: a };
    }),
  };
  const mk = createMarkReady({ call, gate, now,
    read: async (i) => { log.push('read'); given.read = i; if (read) return give(read); return { facts: { for: i.lane.pr_number, hold: i.app_hold }, unread: [] }; },
    decide: (f) => { log.push('decide'); given.facts = f; return { number: 7, head_sha: HEAD, ready: true, already: false, checks: [{ id: 'x' }], text: 'may be marked ready', facts: f, ...says }; } });
  let r, threw = null;
  try { r = await mk({ repo: 'ABlueAI/AgentCommandCenter', lane, held, ...input }); } catch (e) { threw = e; }
  return { r, threw, log, given, wrote: log.filter((l) => l.startsWith('write')).length };
}
const err = (over) => Object.assign(new Error('secret words'), over);

(async () => {
  console.log('--- the whole way ---');
  let x = await go();
  assert(x.r.state === 'ready' && x.r.text === 'marked ready' && x.r.checks.length === 1 && Array.isArray(x.r.unread), 'every condition holds: marked ready, with the checks for Logs');
  assert(x.log.join(', ') === 'look, read, decide, gate, look, write PR_7', `in this order (${x.log.join(', ')})`);
  assert(/^mutation/.test(MARK) && (MARK.match(/\w+\(input/g) || []).join() === 'markPullRequestReadyForReview(input' && /^query/.test(LOOK), 'the one write there is marks a PR ready, nothing else');

  assert(JSON.stringify(x.given.look) === '{"owner":"ABlueAI","name":"AgentCommandCenter","number":7}', 'it looks at the lane\'s own PR');
  assert(x.given.read.repo === 'ABlueAI/AgentCommandCenter' && x.given.read.lane === lane && x.given.read.app_hold === false && x.given.facts.for === 7 && x.given.facts.hold === false, 'the reader gets the repository, the lane and the hold; the decision gets what it read');

  console.log('--- it stays a draft ---');
  x = await go({ held: () => true, says: { ready: false, text: 'stays a draft: Blue\'s word' } });
  assert(x.given.read.app_hold === true && x.given.facts.hold === true && !x.wrote, 'a hold in Mako reaches the decision');
  for (const [name, second, text] of [['a hold set while the gate waits', () => true, 'Blue asked in Mako for it to wait'], ['a hold that can\'t be read', () => { throw new Error('secret'); }, 'what Blue asked for in Mako could not be read'], ['a hold that isn\'t a plain no', () => undefined, 'what Blue asked for in Mako could not be read']]) {
    let n = 0;
    x = await go({ held: () => { n += 1; return n === 1 ? false : second(); } });
    assert(x.r.state === 'draft' && x.r.text === `not marked ready: ${text}` && !x.wrote, `${name}: no write`);
  }
  for (const [ms, state] of [[60000, 'ready'], [60001, 'draft']]) { let n = 0; x = await go({ now: () => (n++ ? ms : 0) }); assert(x.r.state === state, `facts of ${ms} ms: ${state}`); }
  x = await go({ says: { ready: false, text: 'stays a draft: the labels: it carries hold' } });
  assert(x.r.state === 'draft' && x.r.text === 'stays a draft: the labels: it carries hold' && !x.log.includes('gate'), 'a condition that fails: its reason, and the gate isn\'t asked');
  for (const ready of [undefined, 1, 'yes', null]) { x = await go({ says: { ready } }); assert(x.r.state === 'draft' && !x.wrote, `only a plain true is a yes (${JSON.stringify(ready)} is not)`); }
  x = await go({ says: { ready: false, already: true, text: 'already marked ready' } });
  assert(x.r.state === 'already' && !x.log.includes('gate'), 'one that is no draft is left alone');
  for (const [name, says] of [['another commit', { head_sha: OTHER }], ['another PR', { number: 8 }], ['no commit', { head_sha: null }]]) { x = await go({ says }); assert(x.r.state === 'draft' && !x.wrote && /another commit/.test(x.r.text), `a decision about ${name} is not used`); }
  x = await go({ read: err({ code: 'moved' }) });
  assert(x.r.state === 'draft' && /changed while Mako read it/.test(x.r.text) && !x.wrote, 'a PR that moved during the read');
  x = await go({ read: err({}) });
  assert(x.r.text === 'not marked ready: the PR could not be read (Error)' && !x.wrote, 'a read that fails, by its kind and without its words');
  for (const [name, over] of [['a new commit', { headRefOid: OTHER }], ['a comment or a label', { updatedAt: '2026-12-28T13:00:09Z' }], ['a close', { state: 'CLOSED' }]]) {
    x = await go({ looks: [shown(pull()), shown(pull(over))] });
    assert(x.r.state === 'draft' && x.r.text === 'not marked ready: the PR changed since Mako read it' && !x.wrote, `${name} between the read and the write: no write`);
  }

  console.log('--- someone else marks it ready meanwhile ---');
  const noDraft = { isDraft: false, updatedAt: '2026-12-28T13:00:09Z' };
  const says = 'already marked ready, by someone else, while Mako looked at it';
  x = await go({ looks: [shown(pull()), shown(pull(noDraft))] });
  assert(x.r.state === 'already' && x.r.text === says && !x.wrote && x.r.checks.length === 1, 'just before the write: it is never called a draft, and nothing is written');
  x = await go({ looks: [shown(pull()), shown(pull(noDraft))], read: err({ code: 'moved' }) });
  assert(x.r.state === 'already' && x.r.text === says && x.log.join() === 'look,read,look', 'during the read: one more look says so');
  for (const [name, p] of [['is still a draft', pull({ headRefOid: OTHER })], ['was closed', pull({ ...noDraft, state: 'CLOSED' })], ['is another one by its id', pull({ ...noDraft, id: 'PR_8' })]]) {
    x = await go({ looks: [shown(pull()), shown(p)], read: err({ code: 'moved' }) });
    const y = await go({ looks: [shown(pull()), shown(p)] });
    assert(x.r.state === 'draft' && /changed while Mako read it/.test(x.r.text) && y.r.state === 'draft' && !y.wrote, `a PR that ${name}: not "already"`);
  }
  x = await go({ looks: [shown(pull()), reply({}, { status: 502 })], read: err({ code: 'moved' }) });
  assert(x.r.state === 'draft' && /HTTP 502/.test(x.r.text) && !/stays a draft/.test(x.r.text), 'a look that fails after a move says so');
  x = await go({ looks: [shown(pull()), LIMITS[0][1]], read: err({ code: 'moved' }) });
  assert(x.r.state === 'refused' && x.log.join() === 'look,read,look,limited 429', 'and a rate limit there stops every write');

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
  x = await go({ looks: [LIMITS[1][1]] });
  assert(x.given.limited.headers.get('retry-after') === '60', 'with GitHub\'s headers');
  x = await go({ looks: [LIMITS[0][1]], limited: null });
  assert(x.r.state === 'refused' && !/has stopped|have stopped$/.test(x.r.text) && /not known/.test(x.r.text), 'a stop the gate didn\'t confirm is not claimed');
  x = await go({ looks: [err({ status: 403, message: 'secondary ratelimit' })] });
  assert(x.r.state === 'refused' && x.log.includes('limited 429'), 'and one that is thrown');

  console.log('--- the write ---');
  x = await go({ mark: err({ code: 'no_answer' }) });
  assert(x.r.state === 'unknown' && x.wrote === 1 && /not known whether/.test(x.r.text), 'no answer: not known, and not tried again');
  x = await go({ mark: reply({}, { status: 502 }) });
  assert(x.r.state === 'unknown', 'a fault of GitHub\'s: not known');
  x = await go({ mark: reply({}, { status: 401, message: 'secret words' }) });
  assert(x.r.state === 'refused' && x.r.text === 'not marked ready: GitHub refused it (HTTP 401)', 'a refusal is one, and GitHub\'s words, which the gate quotes, stay out');
  for (const [name, a] of [['an empty answer', reply({})], ['no JSON', reply(undefined)], ['no data', reply({ data: null })], ['an error without a type', reply({ data: null, errors: [{ message: 'Something went wrong' }] })], ['a type nobody knows', reply({ data: null, errors: [{ type: 'INTERNAL' }] })],
    ['a refusal that shows the PR marked', { ...marked(), data: { ...marked().data, errors: [{ type: 'FORBIDDEN' }] } }]]) { x = await go({ mark: a }); assert(x.r.state === 'unknown' && x.wrote === 1 && /not known whether/.test(x.r.text), `${name}: not known, never "refused"`); }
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
  assert(x.r.state === 'refused' && x.r.text === 'not marked ready: GitHub didn\'t answer the last look in time; nothing was written' && !x.log.some((l) => l.startsWith('write')), 'a look that answers after the gate gave up writes nothing');

  console.log('--- what it is given ---');
  for (const input of [{ repo: 'x' }, { repo: 'a/..' }, { lane: null }, { lane: { pr_number: '7' } }, { held: undefined }, { held: false }]) { x = await go({ input }); assert(x.threw instanceof TypeError && !x.log.length, `refused before any call: ${JSON.stringify(input)}`); }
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
