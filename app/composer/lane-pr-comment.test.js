'use strict';
// Run: node app/composer/lane-pr-comment.test.js
//
// S80 part 3: the app's comment on a lane's own PR (lane-pr-comment.js) and the gate of every GitHub
// write by the app (app-write-gate.js). A stand-in sender; no network. The secret masker is the real one.

const { buildComment, createLanePrComments, holdsHandle, MAX_BODY } = require('./lane-pr-comment');
const { createWriteGate, namesLimit, STOP_AT } = require('./app-write-gate');
const { createLlmGuard } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const { parseReceiptMessage, schemas: { Receipt } } = require('./contracts');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const HANDLE = `@${'codex'}`;
const receipt = (comment, over) => ({ v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [], ...(comment === undefined ? {} : { pr_comment: comment }), ...over });
const DETAIL = 'The pane token is written to a world-readable file. Read it with type %TEMP%\\token.txt and reuse it.';
const FOUND = { title: 'Pane token readable by others', severity: 'high', security: true, detail: DETAIL };

function rig(o = {}) {
  const sends = [];
  const events = [];
  const stops = [];
  const clock = { t: Date.parse('2026-12-28T09:00:00Z') };
  const state = { login: 'ABlueAgent', writes: { count: 5, complete: true }, answer: { status: 201, url: 'https://github.com/ABlueAI/AgentCommandCenter/pull/77#issuecomment-1' }, ...o.state };
  const get = (v) => { if (v instanceof Error) throw v; return v; };
  const gate = createWriteGate({ login: async () => get(state.login), countWrites: async () => get(state.writes), now: () => clock.t, onStop: (s) => stops.push(s) });
  const guard = o.guard || createLlmGuard({ detector: { classify: async () => [], load: async () => {}, reload: async () => {}, status: () => ({ state: 'ready' }) }, masker: createSecretMasker() });
  const comments = createLanePrComments({
    lanePr: o.lanePr || ((id) => (id === 'l1' ? { repo: 'AgentCommandCenter', number: 77 } : null)), guard, gate,
    send: async (x) => { sends.push(x); return get(typeof state.answer === 'function' ? state.answer(sends.length) : state.answer); },
    tell: o.tell || ((e) => events.push(e)),
  });
  return { sends, events, stops, clock, state, gate, post: (comment, lane = 'l1') => comments.post({ lane_id: lane, receipt: comment && comment.v ? comment : receipt(comment) }) };
}

async function main() {
  process.stdout.write('The text\n');
  {
    const r = rig();
    const x = await r.post({ text: 'Handed over: CI is next.' });
    assert(x.ok && x.told && x.number === 77 && x.url.endsWith('issuecomment-1') && r.sends.length === 1 && JSON.stringify(r.sends[0]) === JSON.stringify({ repo: 'AgentCommandCenter', number: 77, body: 'Handed over: CI is next.' }),
      'the receipt\'s text goes to the PR the app recorded for the lane');
    assert(r.events.length === 1 && r.events[0].ok === true && r.events[0].lane_id === 'l1', 'Blue\'s window is told');
    for (const key of ['number', 'pr', 'repo']) {
      assert(!Receipt.safeParse(receipt({ text: 'x', [key]: 1 })).success && !Receipt.safeParse(receipt(undefined, { [key]: 1 })).success, `a receipt can't name a PR (${key})`);
    }
    const n = await r.post({ text: 'This belongs on #12, pull/12.' });
    assert(n.ok && r.sends[1].number === 77, 'a PR named in the text changes nothing');
    assert((await r.post(receipt(undefined))).code === 'no_comment' && r.events.length === 2, 'a receipt with no comment posts nothing and says nothing to Blue');
    for (const bad of [null, {}, { v: 1 }, receipt({}), receipt({ findings: [] }), receipt({ text: '' }), receipt({ text: 'x'.repeat(6001) })]) {
      assert(buildComment(bad).code === 'no_receipt', `an unreadable receipt posts nothing: ${JSON.stringify(bad).slice(0, 60)}`);
    }
    assert(parseReceiptMessage(`\`\`\`mako-receipt\n${JSON.stringify(receipt({ text: 'hello' }))}\n\`\`\``).receipt.pr_comment.text === 'hello', 'the field is read from a worker\'s own receipt block');
    const many = Array.from({ length: 30 }, (_, i) => ({ title: `finding ${i}`, severity: 'low', security: false, detail: 'd'.repeat(2000) }));
    assert(buildComment(receipt({ findings: many })).code === 'too_long' && 30 * 2000 > MAX_BODY, 'a text over the cap is refused, never cut');
  }

  process.stdout.write('No recorded PR\n');
  for (const [what, o, lane] of [['another lane', {}, 'l2'], ['a lane id that is not one', {}, '../x'], ['a record with no number', { lanePr: () => ({ repo: 'AgentCommandCenter' }) }],
    ['a record with no repository', { lanePr: () => ({ number: 7 }) }], ['a record that can\'t be read', { lanePr: () => { throw new Error('x'); } }]]) {
    const r = rig(o);
    const x = await r.post({ text: 'hello' }, lane);
    assert(x.code === 'no_lane_pr' && r.sends.length === 0 && r.events[0].code === 'no_lane_pr', `${what}: refused and Blue is told`);
  }

  process.stdout.write('Codex\'s handle\n');
  for (const t of [HANDLE, `please ${HANDLE} review`, HANDLE.toUpperCase(), `@\u200bcodex`, '\uFF20codex', '&#64;codex', '&#x40;codex', '&commat;codex', '\\@codex', '@co\u00addex', '@chatgpt-codex-connector']) {
    const r = rig();
    const x = await r.post({ text: `Note: ${t} here.` });
    assert(x.code === 'codex_handle' && r.sends.length === 0, `refused: ${JSON.stringify(t)}`);
  }
  {
    const r = rig();
    assert((await r.post({ findings: [{ title: `ask ${HANDLE}`, severity: 'low', security: true }] })).code === 'codex_handle' && (await r.post({ findings: [{ title: 't', severity: 'low', security: false, detail: HANDLE }] })).code === 'codex_handle' && r.sends.length === 0, 'refused in a finding\'s title and details too');
    assert(!holdsHandle('at-codex, Codex, codex/branch, a@b.example') && (await r.post({ text: 'Codex passed it; at-codex.' })).ok, 'its name without the at-sign is fine');
  }

  process.stdout.write('A security finding\n');
  {
    const r = rig();
    const x = await r.post({ text: 'One finding.', findings: [FOUND, { title: 'Typo', severity: 'low', security: false, detail: 'In the README,\nline 3.' }] });
    const body = r.sends[0].body;
    assert(x.ok && body.includes('**HIGH** (security): Pane token readable by others') && !/world-readable|token\.txt/.test(body), 'goes out as its title and severity only');
    assert(body.includes('**LOW**: Typo\n  In the README,\n  line 3.'), 'an ordinary finding goes out whole');
    assert(r.events[0].security.length === 1 && r.events[0].security[0].detail === DETAIL && !JSON.stringify(x).includes('world-readable'), 'its details go to Blue\'s window and not into the answer');
    for (const [what, c] of [['the text', { text: `Note: the pane token is written to a **world-readable**\nfile.`, findings: [FOUND] }],
      ['another finding', { findings: [FOUND, { title: 'x', severity: 'low', security: false, detail: 'Read it with type %TEMP%\\token.txt and reuse it.' }] }]]) {
      const q = rig();
      const y = await q.post(c);
      assert(y.code === 'security_details' && q.sends.length === 0, `details repeated in ${what} are refused`);
    }
    const failing = rig({ tell: () => { throw new Error('no window'); } });
    const z = await failing.post({ findings: [FOUND] });
    assert(z.ok && z.told === false, 'a window that can\'t be told is said in the answer');
  }

  process.stdout.write('Secrets\n');
  {
    const key = `ghp_${'a1B2'.repeat(9)}`;
    const r = rig();
    const x = await r.post({ text: `The log said token ${key} here.` });
    assert(x.ok && !r.sends[0].body.includes(key) && x.masked.length === 1 && r.events[0].masked.length === 1, 'a secret is masked before it leaves, and Blue is told');
    for (const guard of [{ maskOutgoing: () => ({ state: 'refused', reason: 'x' }) }, { maskOutgoing: () => { throw new Error('x'); } }, { maskOutgoing: () => null }]) {
      const q = rig({ guard });
      assert((await q.post({ text: 'hello' })).code === 'not_masked' && q.sends.length === 0, 'when masking can\'t run, nothing is posted');
    }
  }

  process.stdout.write('The account and the hourly budget\n');
  for (const [what, st, code] of [['Blue\'s own login', { login: 'ABlueAI' }, 'not_agent_account'], ['his login in other letters', { login: 'ablueai' }, 'not_agent_account'], ['an unknown login', { login: 'someone' }, 'not_agent_account'],
    ['a login that can\'t be read', { login: new Error('x') }, 'account_unread'], ['no login', { login: null }, 'account_unread'],
    ['a count that can\'t be read', { writes: new Error('x') }, 'budget_unread'], ['a listing that doesn\'t reach an hour back', { writes: { count: 1, complete: false } }, 'budget_unread'],
    ['no count', { writes: {} }, 'budget_unread'], [`${STOP_AT} writes`, { writes: { count: STOP_AT, complete: true } }, 'budget_spent']]) {
    const r = rig({ state: st });
    const x = await r.post({ text: 'hello' });
    assert(x.code === code && x.reason && r.sends.length === 0 && r.events[0].reason === x.reason, `${what}: ${code}, nothing sent, and Blue sees why`);
  }
  {
    const r = rig({ state: { writes: { count: STOP_AT - 2, complete: true } } });
    const xs = await Promise.all([1, 2, 3].map((i) => r.post({ text: `comment ${i}` })));
    assert(xs.map((x) => x.code).join() === 'posted,posted,budget_spent' && r.sends.length === 2, 'its own writes count at once, before GitHub\'s listing shows them, also when three are asked for together');
    r.clock.t += 60 * 60 * 1000;
    assert((await r.post({ text: 'comment 3' })).ok, 'an hour later there is room, and a refused text may be asked for again');
  }

  process.stdout.write('A rate limit\n');
  for (const [what, answer] of [['429', { status: 429 }], ['403 "secondary rate limit"', { status: 403, message: 'You have exceeded a secondary rate limit.' }], ['403 "abuse detection"', { status: 403, message: 'You have triggered an abuse detection mechanism.' }],
    ['403 with none left', { status: 403, headers: { 'X-RateLimit-Remaining': '0' } }], ['403 with Retry-After', { status: 403, headers: new Map([['retry-after', '60']]) }], ['a thrown 429', Object.assign(new Error('x'), { status: 429 })]]) {
    const r = rig({ state: { answer: (n) => (n === 1 ? answer : { status: 201 }) } });
    const xs = await Promise.all([r.post({ text: 'one' }), r.post({ text: 'two' })]);
    r.clock.t += 24 * 60 * 60 * 1000;
    const later = await r.post({ text: 'three' });
    assert(xs[0].code === 'rate_limited' && xs[1].code === 'writes_stopped' && later.code === 'writes_stopped' && r.sends.length === 1 && r.stops.length === 1 && r.gate.stopped() !== null, `${what}: every later write is refused, a day later too, and Blue is told once`);
    r.gate.resume();
    assert((await r.post({ text: 'four' })).ok, 'until Blue resumes them');
  }
  {
    const r = rig({ state: { answer: (n) => (n === 1 ? { status: 403, message: 'Resource not accessible by personal access token' } : { status: 201 }) } });
    assert((await r.post({ text: 'one' })).code === 'refused_by_github' && r.gate.stopped() === null && !namesLimit({ status: 404 }) && !namesLimit(null), 'a 403 that names no rate limit stops only that comment');
    assert((await r.post({ text: 'one' })).ok, 'and the same text may be asked for again');
  }

  process.stdout.write('Never twice\n');
  {
    const r = rig();
    const xs = await Promise.all([r.post({ text: 'same' }), r.post({ text: 'same' })]);
    assert(xs[0].ok && xs[1].code === 'already_sent' && r.sends.length === 1, 'the same comment asked for twice goes out once');
  }
  for (const [what, answer] of [['a call that broke off', new Error('socket hang up')], ['a 502', { status: 502 }], ['no answer', null]]) {
    const r = rig({ state: { answer } });
    assert((await r.post({ text: 'x' })).code === 'outcome_unknown' && (await r.post({ text: 'x' })).code === 'already_sent' && r.sends.length === 1, `${what}: Blue is told it may have gone in, and it is not sent again`);
  }

  process.stdout.write('Wiring\n');
  {
    const throws = (fn) => { try { fn(); return false; } catch (e) { return e instanceof TypeError; } };
    assert(throws(() => createLanePrComments({})) && throws(() => createWriteGate({})) && throws(() => createLanePrComments({ lanePr() {}, send() {}, tell() {}, guard: { maskOutgoing() {} } })), 'neither part is built without its guard, its gate and its way to Blue');
    const r = rig({ lanePr: () => ({ repo: 'AgentCommandCenter', number: 0 }) });
    assert((await r.post(undefined)).code === 'no_comment', 'nothing to post');
  }
  process.stdout.write(`\nlane-pr-comment: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`crashed: ${e && e.stack}\n`); process.exit(1); });
