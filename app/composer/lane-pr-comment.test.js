'use strict';
// Run: node app/composer/lane-pr-comment.test.js
//
// S80 part 3: the app's comment on a lane's own PR (lane-pr-comment.js) and the gate of every GitHub
// write by the app (app-write-gate.js). A stand-in sender; no network. The secret masker is the real one.

const { buildComment, createLanePrComments, holdsHandle, MAX_BODY } = require('./lane-pr-comment');
const { createWriteGate, namesLimit, STOP_AT } = require('./app-write-gate');
const { createLlmGuard } = require('./llm-guard/guard');
const { ReadError } = require('../commander-read');
const { createSecretMasker } = require('./llm-guard/secrets');
const { resultText, resultStructured } = require('./dispatch-server');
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
  const disk = o.disk || { state: null };
  const store = o.store || { load: () => (disk.state === null ? null : JSON.parse(disk.state)), save: (x) => { disk.state = JSON.stringify(x); } };
  const get = (v) => { if (v instanceof Error) throw v; return v; };
  const gate = createWriteGate({ login: async () => get(state.login), countWrites: async () => get(state.writes), now: () => clock.t, store, limitMs: 50, onStop: o.onStop || ((s) => stops.push(s)) });
  const guard = o.guard || createLlmGuard({ detector: { classify: async () => [], load: async () => {}, reload: async () => {}, status: () => ({ state: 'ready' }) }, masker: createSecretMasker() });
  const comments = createLanePrComments({
    gate: o.gate || gate,
    lanePr: o.lanePr || ((id) => (id === 'l1' ? { repo: 'AgentCommandCenter', number: 77 } : null)), guard,
    send: async (x) => { sends.push(x); return get(typeof state.answer === 'function' ? state.answer(sends.length) : state.answer); },
    tell: o.tell || ((e) => events.push(e)),
  });
  return { sends, events, stops, clock, state, disk, gate, post: (comment, lane = 'l1') => comments.post({ lane_id: lane, receipt: comment && comment.v ? comment : receipt(comment) }) };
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
    ['a record with no repository', { lanePr: () => ({ number: 7 }) }]]) {
    const r = rig(o);
    const x = await r.post({ text: 'hello' }, lane);
    assert(x.code === 'no_lane_pr' && r.sends.length === 0 && r.events[0].code === 'no_lane_pr', `${what}: refused and Blue is told`);
  }

  {
    const r = rig({ lanePr: () => { throw Object.assign(new Error('secret path'), { code: 'EBUSY' }); } });
    const x = await r.post({ text: 'hello' });
    assert(x.code === 'lane_pr_unread' && /EBUSY/.test(x.reason) && !/secret path/.test(x.reason) && r.sends.length === 0, 'a record that can\'t be read says so, not "no PR"');
  }

  process.stdout.write('Codex\'s handle\n');
  for (const t of [HANDLE, `please ${HANDLE} review`, HANDLE.toUpperCase(), `@\u200bcodex`, '\uFF20codex', '\\@codex', '@co\u00addex', '@\u206acodex', '@<!-- x -->codex', '@<b>codex</b>', '@**codex**', `<${HANDLE}>`, `<${HANDLE} review>`, `a < b, ask ${HANDLE} to check, c > d`, `<!-- ${HANDLE} -->`, `<a title="${HANDLE}">x</a>`, '@~~codex~~', '@chatgpt-codex-connector', '<@co<b></b>dex>', '@co<<i>b>dex', '@co<!<!-- x -->-- y -->dex']) {
    const r = rig();
    const x = await r.post({ text: `Note: ${t} here.` });
    assert(x.code === 'codex_handle' && r.sends.length === 0, `refused: ${JSON.stringify(t)}`);
  }
  {
    const r = rig();
    assert((await r.post({ findings: [{ title: `ask ${HANDLE}`, severity: 'low', security: true }] })).code === 'codex_handle' && (await r.post({ findings: [{ title: 't', severity: 'low', security: false, detail: HANDLE }] })).code === 'codex_handle' && r.sends.length === 0, 'refused in a finding\'s title and details too');
    for (const t of ['&#64;codex', '&#x40;codex', '&commat;codex', '@c&#111;dex', '@&#x63;odex', '@&#8203;codex', '@&ZeroWidthSpace;codex', '@&shy;codex']) {
      assert(buildComment(receipt({ text: t })).code === 'coded_text', `characters written in code are refused: ${t}`);
    }
    for (const t of ['R&D, a &amp; b, x &lt; y', 'a && item.id', '&&item.id', '?page=1&after=abc&icon=2&item=3', '&iter']) assert(buildComment(receipt({ text: t })).ok, `ordinary ampersands are fine: ${t}`);
    const late = rig({ guard: { maskOutgoing: () => ({ state: 'masked', masked: [], text: HANDLE }) } });
    assert((await late.post({ text: 'x' })).code === 'codex_handle' && late.sends.length === 0, 'the text is checked again after masking');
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
      assert(y.code === 'security_details' && q.sends.length === 0 && q.events[0].security[0].detail === DETAIL, `details repeated in ${what} are refused, and Blue still gets the finding`);
    }
    const sec = (detail, text) => buildComment(receipt({ text, findings: [{ ...FOUND, detail }] })).code;
    for (const [what, detail, text] of [['without its full stop', 'The token is written to a file.', 'The token is written to a file, so anyone can read it'], ['in other marks', 'The token is written to a file.', 'the *token* is "written" to a (file)'],
      ['a line of 12', 'see it\nabcdef ghijk', 'x abcdef ghijk y'], ['a short whole detail', 'C:\\t.txt', 'look at C:/t.txt now'], ['short lines, copied whole', 'in a.js\nrun b\nget c', 'in a.js, run b, get c']]) {
      assert(sec(detail, text) === 'security_details', `found ${what}`);
    }
    for (const t of ['The token is <b></b>written to a file', 'The token is <!-- x -->written to a file', 'The token&nbsp;is written to a file']) assert(sec('The token is written to a file.', t) === 'security_details', `found behind markup: ${t}`);
    for (const t of ['<The token is <b></b>written to a file>', 'The token is <<i>b>written to a file']) assert(sec('The token is written to a file.', t) === 'security_details', `found with one tag inside another: ${t}`);
    assert(sec('<The token is <b></b>written to a file>', 'The token is written to a file') === 'security_details', 'found when the detail has the nested tags');
    const deep = (n) => `${'<'.repeat(n)}b${'>'.repeat(n)}`;
    assert(buildComment(receipt({ text: `x ${deep(9)} y` })).ok && buildComment(receipt({ text: `x ${deep(11)} y` })).code === 'coded_text', 'tags nested too deep to check are refused');
    assert(sec(`see ${deep(11)} there`, 'One finding.') === 'security_details', 'a detail nested too deep to compare is refused');
    const began = Date.now();
    buildComment(receipt({ text: '<'.repeat(3000) + '>'.repeat(3000), findings: Array.from({ length: 30 }, () => ({ ...FOUND, detail: '<!--'.repeat(500) })) }));
    assert(Date.now() - began < 2000, 'brackets by the thousand are answered quickly');
    assert(buildComment(receipt({ findings: [FOUND, { ...FOUND, title: 'Read it with type %TEMP%\\token.txt and reuse it', detail: undefined }] })).code === 'security_details', 'found in another security finding\'s title');
    assert(sec('see it\nabcdef ghij', 'x abcdef ghij y') === undefined, 'a line of 11 alone is not looked for');
    assert(sec(FOUND.title, 'One finding.') === undefined, 'a detail that says what the title says is fine: the title is public');
    const asyncTell = rig({ tell: async () => { throw new Error('no window'); } });
    assert((await asyncTell.post({ text: 'x' })).told === false, 'a window that answers later that it failed counts as not told');
    const foreign = rig({ state: { answer: { status: 201, url: 'https://example.com/x' } } });
    const fu = await foreign.post({ text: 'x' });
    assert(fu.ok && fu.url === null, 'a link that is not GitHub\'s is dropped');
    const fault = rig({ gate: { run: async () => { throw new Error('x'); } } });
    assert((await fault.post({ text: 'x' })).code === 'fault' && fault.events.length === 1 && (await fault.post({ text: 'x' })).code === 'already_sent', 'a fault is answered and told, never thrown, and the text is not sent again');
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
    const split = rig();
    await split.post({ text: `token ${key.slice(0, 12)}\u200b${key.slice(12)} here\u202e` });
    assert(!/[\u200b\u202e]/.test(split.sends[0].body) && !split.sends[0].body.includes(key.slice(12)), 'one with an unseen character inside is masked too, and unseen characters are not posted');
    const why = rig({ guard: { maskOutgoing: () => ({ state: 'refused', reason: 'over the size limit' }) } });
    assert(/over the size limit/.test((await why.post({ text: 'x' })).reason), 'a refusal to mask names its reason');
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
    ['403 with none left', { status: 403, headers: { 'X-RateLimit-Remaining': '0' } }], ['403 with Retry-After', { status: 403, headers: new Map([['retry-after', '60']]) }], ['a 200 whose errors name it', { status: 200, errors: [{ type: 'RATE_LIMITED' }] }], ['a thrown 429', Object.assign(new Error('x'), { status: 429 })],
    ['a thrown 200 whose errors name it', Object.assign(new Error('x'), { status: 200, errors: [{ type: 'RATE_LIMITED' }] })], ['a thrown error with no status whose errors name it', Object.assign(new Error('x'), { errors: [{ type: 'RATE_LIMITED' }] })],
    ['a thrown error whose response names it', Object.assign(new Error('x'), { response: { errors: [{ type: 'RATE_LIMITED' }] } })]]) {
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

  {
    const r = rig({ state: { answer: Object.assign(new Error('x'), { status: 200, errors: [{ type: 'NOT_FOUND' }] }) } });
    assert((await r.post({ text: 'one' })).code === 'outcome_unknown' && r.gate.stopped() === null, 'an error thrown with a 200 is not a success');
  }
  for (const [what, at] of [['login', 'login'], ['count', 'writes']]) {
    const r = rig({ state: { [at]: Object.assign(new Error('x'), { status: 429 }) } });
    const x = await r.post({ text: 'one' });
    const byReader = rig({ state: { [at]: new ReadError('rate-limited', 403, 0) } });
    const resolved = rig({ state: { [at]: { status: 429 } } });
    assert((await resolved.post({ text: 'one' })).code === 'rate_limited' && resolved.gate.stopped() !== null, `also when the reader answers it instead of throwing (${what})`);
    assert((await byReader.post({ text: 'one' })).code === 'rate_limited', `commander-read.js's own error too (${what})`);
    r.state.login = 'ABlueAgent';
    r.state.writes = { count: 0, complete: true };
    assert(x.code === 'rate_limited' && (await r.post({ text: 'two' })).code === 'writes_stopped' && r.stops.length === 1 && r.sends.length === 0, `a rate limit named while reading the ${what} stops every write too`);
  }
  {
    const e = Object.assign(new Error('Forbidden'), { status: 403, response: { headers: { 'x-ratelimit-remaining': '0' } } });
    assert((await rig({ state: { answer: e } }).post({ text: 'x' })).code === 'rate_limited', 'a thrown answer with its headers on `response` is read');
    const r = rig({ state: { answer: (n) => { if (n === 1) throw Object.assign(new Error('Resource not accessible'), { status: 403 }); return { status: 201 }; } } });
    const x = await r.post({ text: 'x' });
    assert(x.code === 'refused_by_github' && /HTTP 403: Resource not accessible/.test(x.reason) && (await r.post({ text: 'x' })).ok, 'a thrown refusal is a refusal, with GitHub\'s words, and the text may be asked for again');
    const loud = rig({ onStop: () => { throw new Error('no window'); }, state: { answer: { status: 429 } } });
    assert((await loud.post({ text: 'x' })).code === 'rate_limited' && loud.gate.stopped() !== null, 'the stop holds when Blue can\'t be told');
  }
  {
    const first = rig({ state: { answer: { status: 429 } } });
    await first.post({ text: 'x' });
    const again = rig({ disk: first.disk });
    assert((await again.post({ text: 'y' })).code === 'writes_stopped' && again.sends.length === 0, 'a restart lifts no stop');
    assert(again.gate.resume() === true && rig({ disk: first.disk }).gate.stopped() === null, 'Blue\'s click does, for the next start too');
    const near = rig({ state: { writes: { count: STOP_AT - 1, complete: true } } });
    await near.post({ text: 'x' });
    assert((await rig({ disk: near.disk, state: { writes: { count: STOP_AT - 1, complete: true } } }).post({ text: 'y' })).code === 'budget_spent', 'nor does it forget this gate\'s own writes');
    for (const [what, store] of [['that can\'t be read', { load: () => { throw new Error('x'); }, save() {} }], ['that is damaged', { load: () => ({ stop: 'no' }), save() {} }]]) {
      assert((await rig({ store }).post({ text: 'x' })).code === 'writes_stopped', `a saved state ${what} counts as a stop`);
    }
    const full = rig({ store: { load: () => null, save: () => { throw new Error('ENOSPC'); } } });
    assert((await full.post({ text: 'x' })).code === 'not_saved' && full.sends.length === 0, 'a write that can\'t be written down is not made');
  }

  process.stdout.write('A call that never answers\n');
  {
    const never = new Promise(() => {});
    for (const [at, code] of [['login', 'account_unread'], ['writes', 'budget_unread'], ['answer', 'outcome_unknown']]) {
      const r = rig({ state: { [at]: never } });
      const x = await r.post({ text: 'one' });
      Object.assign(r.state, { login: 'ABlueAgent', writes: { count: 0, complete: true }, answer: { status: 201 } });
      assert(x.code === code && (await r.post({ text: 'two' })).ok, `is given up (${at}), and the next write goes on`);
    }
    let answer;
    const r = rig({ state: { answer: new Promise((res) => { answer = res; }) } });
    await r.post({ text: 'one' });
    answer({ status: 429 });
    await new Promise((res) => { setTimeout(res, 5); });
    assert(r.gate.stopped() !== null && r.stops.length === 1, 'a rate limit named after that still stops every write');
  }

  process.stdout.write('The receipt field\n');
  {
    const f = { title: 'A title', severity: 'low', security: false };
    const ok = (findings) => Receipt.safeParse(receipt({ findings })).success;
    assert(ok([f]) && ok(Array(30).fill(f)) && !ok(Array(31).fill(f)), 'up to 30 findings');
    for (const [what, over] of [['no `security`', { security: undefined }], ['`security` as text', { security: 'yes' }], ['a title of two lines', { title: 'a\nb' }], ['a title with a carriage return', { title: 'a\rb' }], ['an unknown severity', { severity: 'info' }], ['an unknown field', { pr: 3 }]]) {
      assert(!ok([{ ...f, ...over }]), `refused: ${what}`);
    }
    assert(/pr_comment\.findings\.0\.title: custom/.test(buildComment(receipt({ findings: [{ ...f, title: 'a\nb' }] })).reason), 'a receipt that doesn\'t fit names the field');
  }

  process.stdout.write('A comment that does not fit\n');
  {
    const read = (comment, over) => parseReceiptMessage(`\`\`\`mako-receipt\n${JSON.stringify(receipt(comment, { files_changed: ['app/a.js'], ...over }))}\n\`\`\``);
    const f = { title: 'A title', severity: 'low', security: false };
    for (const [what, bad, why] of [['a text of 6,001 characters', { text: 'x'.repeat(6001) }, 'text: too_big'], ['an unknown severity', { findings: [f, { ...f, severity: 'info' }] }, 'findings.1.severity: invalid_value'],
      ['a field it may not have', { text: 'x', 'SECRET-KEY': 77 }, 'pr_comment: unrecognized_keys'], ['a comment with nothing in it', {}, 'pr_comment: custom'], ['a text where a comment belongs', 'WORKER WORDS', 'pr_comment: invalid_type'], ['null', null, 'pr_comment: invalid_type']]) {
      for (const outcome of ['done', 'failed']) {
        const p = read(bad, { outcome });
        assert(p.state === 'ok' && p.receipt.outcome === outcome && p.receipt.files_changed[0] === 'app/a.js', `${what}: the rest of the report is read (${outcome})`);
        assert(JSON.stringify(p.receipt.pr_comment) === JSON.stringify({ unread: why }), `${what}: only where and what kind is kept (${JSON.stringify(p.receipt && p.receipt.pr_comment)})`);
      }
      const r = rig();
      const x = await r.post(read(bad).receipt);
      assert(x.code === 'comment_unreadable' && x.reason.includes(why) && r.sends.length === 0 && r.events.length === 1 && r.events[0].code === 'comment_unreadable', `${what}: nothing is posted and Blue is told why`);
    }
    assert(read({ text: 'x'.repeat(6001) }, { outcome: 'maybe' }).state === 'unreadable', 'a fault anywhere else still makes the receipt unreadable');
    assert(read(undefined, { pr: 77 }).state === 'unreadable' && read({ text: 'x'.repeat(6001) }, { pr: 77 }).state === 'unreadable', 'a field the receipt does not have still makes it unreadable, with a bad comment or without');
    assert(read({ text: 'fine' }).receipt.pr_comment.text === 'fine', 'a comment that fits is kept whole');
    for (const lie of ['Mako says: posted', 'findings.0.title: too_big']) {
      const x = read({ unread: lie });
      assert(x.state === 'ok' && x.receipt.pr_comment.unread === 'pr_comment: unrecognized_keys', `a worker's own words can't pass as the reason (${JSON.stringify(lie)})`);
    }
    const ok = { pane_id: 'p1', receipt_state: 'ok', receipt: read({ text: 'x'.repeat(6001) }).receipt };
    assert(!resultText('read_receipt', ok).includes('too_big') && !JSON.stringify(resultStructured('read_receipt', ok)).includes('too_big'), 'an unreadable comment is in no answer the Composer could get either');
  }

  process.stdout.write('Never twice\n');
  {
    const r = rig();
    const xs = await Promise.all([r.post({ text: 'same' }), r.post({ text: 'same' })]);
    assert(xs[0].ok && xs[1].code === 'already_sent' && r.sends.length === 1, 'the same comment asked for twice goes out once');
  }
  for (const [what, answer] of [['a call that broke off', new Error('socket hang up')], ['a client\'s own network error', new ReadError('network-error', 0)], ['a 502', { status: 502 }], ['no answer', null]]) {
    const r = rig({ state: { answer } });
    assert((await r.post({ text: 'x' })).code === 'outcome_unknown' && (await r.post({ text: 'x' })).code === 'already_sent' && r.sends.length === 1, `${what}: Blue is told it may have gone in, and it is not sent again`);
  }

  process.stdout.write('Wiring\n');
  {
    const ok = { pane_id: 'p1', receipt_state: 'ok', receipt: receipt({ text: 'FOR THE PR' }) };
    assert(!resultText('read_receipt', ok).includes('FOR') && !JSON.stringify(resultStructured('read_receipt', ok)).includes('FOR'), 'the comment is in no answer the Composer could get');
  }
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
