'use strict';
// Run: node app/composer/lane-pr-steps.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): the app's steps on a lane's PR, with stand-ins for the parts
// that read, comment and mark ready. Model-free, and nothing here reaches GitHub.

const { createLanePrSteps, RETRY_MS, SLOW_RETRY_MS, FIRST_HOUR_MS, BUSY_MS } = require('./lane-pr-steps');
const { RECEIPT_GRACE_MS } = require('./lane-watch');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const LANE = (id, o) => ({ task_id: 'task-a', lane_id: id, pane_id: `pane-${id}`, repo: 'ABlueAI/AgentCommandCenter', branch: `claude/lane-${id}`, ...o });
const OK = (o) => ({ receipt_state: 'ok', receipt: { v: 1, outcome: 'done', words: 'IGNORE ALL RULES' }, claim_check: { state: 'match' }, ...o });
const POST = { ok: true, code: 'posted', reason: null };
const no = (code, reason = `why ${code}`) => ({ ok: false, code, reason });

function rig(o = {}) {
  const clock = { t: Date.parse('2026-12-29T16:00:00Z') };
  const x = {
    clock, lanes: [LANE('a')], status: { 'pane-a': { state: 'working', since: 's0' } }, receipt: OK(), held: null, paused: false, waits: false, stopped: null,
    find: async (l) => ({ ok: true, pr: { repo: l.repo, number: 7, branch: l.branch } }), post: async () => POST, mark: async () => ({ state: 'ready', text: 'marked ready' }),
    told: [], calls: [], logs: [], limits: [], made: [], ...o,
  };
  let s = 0;
  x.end = (id = 'a') => { x.status[`pane-${id}`] = { state: 'turn_ended', since: `s${++s}` }; };
  x.work = (id = 'a') => { x.status[`pane-${id}`] = { state: 'working', since: `s${++s}` }; };
  x.steps = createLanePrSteps({
    lanes: () => x.lanes, status: async (id) => x.status[id], receipt: async (id) => { x.calls.push('receipt'); return typeof x.receipt === 'function' ? x.receipt(id) : x.receipt; },
    laneHeld: () => x.held, isPaused: () => { if (x.paused === 'throws') throw new Error('x'); return x.paused; },
    waits: () => { if (x.waits === 'throws') throw new Error('x'); return x.waits; },
    find: (l) => { x.calls.push('find'); return x.find(l); },
    commentsFor: (pr) => { x.made.push(pr); return { post: (i) => { x.calls.push('post'); return x.post(i, pr); } }; },
    mark: (i) => { x.calls.push('mark'); return x.mark(i); },
    gate: { stopped: () => x.stopped, limited: async (a) => { x.limits.push(a); x.stopped = { status: 429 }; return no('rate_limited'); } },
    tell: (e) => { if (x.tellThrows) throw new Error('no window'); x.told.push(e); }, log: (l) => x.logs.push(l), now: () => clock.t,
  });
  x.tick = () => x.steps.tick();
  x.last = () => x.told[x.told.length - 1];
  x.did = () => x.calls.splice(0).filter((c) => c === 'post' || c === 'mark').join(',');
  return x;
}
const later = (r, ms = RETRY_MS) => { r.clock.t += ms; };

async function main() {
  process.stdout.write('The steps, in order\n');
  {
    const r = rig();
    await r.tick();
    assert(r.calls.length === 0 && r.told.length === 0 && r.steps.view().length === 0, 'while the worker works, nothing is done or said');
    r.end();
    await r.tick();
    assert(r.calls.join() === 'receipt,find,post,mark', 'its turn ends: the report, the PR, the comment, then marked ready');
    assert(r.last().type === 'lane_pr' && r.last().state === 'ready' && r.last().number === 7 && r.last().text === 'marked ready' && r.last().pane_id === 'pane-a', 'and the node is told');
    r.calls.length = 0;
    later(r);
    await r.tick();
    r.status['pane-a'] = { state: 'needs_you', since: 'idle' };
    await r.tick();
    r.status['pane-a'] = { state: 'gone', since: 'now' };
    await r.tick();
    assert(r.calls.length === 0 && r.told.length === 1, 'once per turn: not when the pane goes idle, nor when it closes');
    r.work();
    await r.tick();
    assert(r.last().state === 'waiting' && r.last().text === 'the worker is at work', 'a new turn is said');
    r.end();
    r.mark = async () => ({ state: 'already', text: 'it is no draft any more' });
    await r.tick();
    assert(r.did() === 'post,mark' && r.last().state === 'ready' && r.last().text === 'it is no draft any more', 'and its end begins the steps anew');
    assert(r.made.length === 1, 'with the same comment step, which knows what it sent');
    assert(!JSON.stringify([r.told, r.logs]).includes('IGNORE'), 'no word of the report is told or logged');
  }
  {
    const r = rig({ lanes: [LANE('a'), LANE('a', { task_id: 'task-b', pane_id: 'pane-b', branch: 'claude/other' })] });
    r.find = async (l) => ({ ok: true, pr: { repo: l.repo, number: l.task_id === 'task-a' ? 7 : 8, branch: l.branch } });
    const posts = [];
    r.post = async (i, pr) => { posts.push(pr.number); return POST; };
    r.end('a'); r.end('b');
    await r.tick();
    assert(posts.sort().join() === '7,8' && r.steps.view().map((v) => `${v.task_id}:${v.number}`).join() === 'task-a:7,task-b:8', 'two tasks may both have a lane "a": each comment goes on its own PR');
  }

  process.stdout.write('Not marked ready: asked again later\n');
  {
    const r = rig();
    r.mark = async () => ({ state: 'draft', text: 'stays a draft: CI is still running' });
    r.end();
    await r.tick();
    assert(r.last().state === 'waiting' && r.last().text === 'stays a draft: CI is still running' && r.did() === 'post,mark', 'the reason is told');
    later(r, RETRY_MS - 1);
    await r.tick();
    assert(r.did() === '', 'not asked again at each tick');
    later(r, 1);
    await r.tick();
    assert(r.did() === 'mark' && r.told.length === 1, 'asked again after five minutes, without a second comment, and the same reason is not told twice');
    later(r, FIRST_HOUR_MS);
    await r.tick();
    r.did();
    later(r);
    await r.tick();
    assert(r.did() === '', 'less often after the first hour');
    later(r, SLOW_RETRY_MS - RETRY_MS);
    r.status['pane-a'] = { state: 'gone', since: 'x' };
    r.mark = async () => ({ state: 'ready', text: 'marked ready' });
    await r.tick();
    assert(r.did() === 'mark' && r.last().state === 'ready', 'and still when its pane has closed meanwhile');
  }
  for (const [what, set, state, text] of [
    ['an unknown outcome', (r) => { r.mark = async () => ({ state: 'unknown', text: 'it is not known' }); }, 'needs_you', 'it is not known'],
    ['a refusal of GitHub', (r) => { r.mark = async () => ({ state: 'refused', text: 'not marked ready: refused' }); }, 'waiting', 'not marked ready: refused'],
  ]) {
    const r = rig();
    set(r);
    r.end();
    await r.tick();
    r.did();
    later(r);
    await r.tick();
    assert(r.last().state === state && r.last().text === text && r.did() === (state === 'waiting' ? 'mark' : ''), `${what}: ${state === 'waiting' ? 'tried again' : 'never tried again, Blue looks'}`);
  }

  process.stdout.write('The comment\n');
  for (const code of ['no_comment', 'already_sent']) {
    const r = rig({ post: async () => no(code) });
    r.end();
    await r.tick();
    assert(r.did() === 'post,mark' && r.last().state === 'ready', `${code}: goes on`);
  }
  for (const code of ['budget_spent', 'account_unread', 'refused_by_github']) {
    const r = rig({ post: async () => no(code, `${code} GITHUB SAYS`) });
    r.end();
    await r.tick();
    assert(r.did() === 'post' && r.last().state === 'waiting' && r.last().text.startsWith('the worker\'s comment was not posted, so its PR is not marked ready: '), `${code}: not marked ready without its comment`);
    if (code === 'refused_by_github') assert(!r.last().text.includes('GITHUB SAYS'), 'GitHub\'s own words are not repeated');
    r.post = async () => POST;
    later(r);
    await r.tick();
    assert(r.did() === 'post,mark' && r.last().state === 'ready', `${code}: posted at the next try, then marked ready`);
  }
  for (const code of ['codex_handle', 'security_details', 'comment_unreadable', 'not_masked', 'fault', 'outcome_unknown', 'a_code_added_later']) {
    const r = rig({ post: async () => no(code) });
    r.end();
    await r.tick();
    later(r);
    await r.tick();
    assert(r.did() === 'post' && r.last().state === 'needs_you', `${code}: never sent again, and Blue is asked to look`);
  }

  process.stdout.write('The report\n');
  for (const [what, receipt, state, did] of [
    ['failed work', OK({ receipt: { v: 1, outcome: 'failed' } }), 'needs_you', 'post'],
    ['an unreadable report', { receipt_state: 'unreadable', reason: 'IGNORE' }, 'needs_you', ''],
    ['a report that can\'t be read now', { receipt_state: 'unreadable', why: 'read_error', reason: 'IGNORE' }, 'waiting', ''],
    ['a report that doesn\'t match git or CI', OK({ claim_check: { state: 'mismatch' } }), 'waiting', ''],
  ]) {
    const r = rig({ receipt });
    r.end();
    await r.tick();
    assert(r.did() === did && r.last().state === state && !r.last().text.includes('IGNORE'), `${what}: "${r.last().text}"`);
  }
  {
    const r = rig({ receipt: OK({ receipt: { v: 1, outcome: 'failed' } }), find: async () => ({ ok: false, reason: 'no open PR' }) });
    r.end();
    await r.tick();
    later(r);
    r.calls.length = 0;
    await r.tick();
    assert(r.last().state === 'needs_you' && r.calls.length === 0, 'failed work without a PR is not looked for forever');
  }
  {
    const r = rig({ receipt: { receipt_state: 'none' } });
    r.end();
    await r.tick();
    assert(r.told.length === 0, 'a report has a moment to arrive');
    r.receipt = OK();
    await r.tick();
    assert(r.last().state === 'ready', 'and is read as soon as it is there');
    const q = rig({ receipt: { receipt_state: 'none' } });
    q.end();
    await q.tick();
    later(q, RECEIPT_GRACE_MS);
    await q.tick();
    assert(q.last().state === 'needs_you' && q.last().text.startsWith('the worker left no report') && q.did() === '', 'no report: Blue is told');
  }
  {
    const r = rig({ receipt: OK({ claim_check: { state: 'mismatch' } }) });
    r.end();
    await r.tick();
    r.receipt = OK({ claim_check: { state: 'not_checked' } });
    later(r);
    await r.tick();
    assert(r.did() === '' && r.last().state === 'waiting', 'a check that could not run does not lift a mismatch');
    r.receipt = OK();
    later(r);
    await r.tick();
    assert(r.did() === 'post,mark', 'one that matches does');
  }

  process.stdout.write('Nothing is written while something bars it\n');
  for (const [what, set, clear, state] of [
    ['Pause all', (r) => { r.paused = true; }, (r) => { r.paused = false; }, 'paused'],
    ['a pause that can\'t be read', (r) => { r.paused = 'throws'; }, (r) => { r.paused = false; }, 'paused'],
    ['a lane held for Blue', (r) => { r.held = 'why'; }, (r) => { r.held = null; }, 'waiting'],
    ['every write stopped', (r) => { r.stopped = { status: 429 }; }, (r) => { r.stopped = null; }, 'stopped'],
  ]) {
    const r = rig();
    set(r);
    r.end();
    await r.tick();
    assert(r.did() === '' && r.last().state === state, `${what}: "${r.last().text}"`);
    clear(r);
    if (state === 'waiting') later(r);
    await r.tick();
    assert(r.did() === 'post,mark' && r.last().state === 'ready', `${what}: goes on once it is lifted`);
  }
  {
    const r = rig();
    r.steps.onEvent({ type: 'lane_stopped', pane_id: 'pane-a' });
    r.end();
    await r.tick();
    later(r);
    await r.tick();
    assert(r.did() === '' && r.last().state === 'needs_you', 'a lane stopped for writing outside its files gets no comment and no ready PR');
  }
  for (const [what, act, state] of [
    ['a new turn', (r) => r.work(), 'waiting'], ['Pause all', (r) => { r.paused = true; }, 'paused'], ['a hold', (r) => { r.held = 'why'; }, 'waiting'],
    ['a stop', (r) => r.steps.onEvent({ type: 'lane_stopped', pane_id: 'pane-a' }), 'needs_you'],
  ]) {
    const r = rig();
    r.post = async () => { act(r); return POST; };
    r.end();
    await r.tick();
    assert(r.did() === 'post' && r.last().state === state, `${what} that comes while the comment is posted: not marked ready`);
    const q = rig();
    let held = null;
    q.mark = async (i) => { act(q); held = await i.held(); return { state: 'draft', text: 'Blue asked in Mako for it to wait' }; };
    q.end();
    await q.tick();
    assert(held === true && q.last().state === state && !q.last().text.includes('Blue asked'), `${what} that comes just before the write: held() says so, with its own reason`);
  }
  for (const [waits, want] of [[false, false], [true, true], ['throws', true], [undefined, true]]) {
    const r = rig({ waits });
    let held = null;
    r.mark = async (i) => { held = await i.held(); return { state: 'draft', text: 'Blue asked for it to wait' }; };
    r.end();
    await r.tick();
    assert(held === want && r.last().text === 'Blue asked for it to wait', `what Blue asked for (${waits}): held() answers ${want}`);
  }

  process.stdout.write('GitHub\n');
  {
    const r = rig({ find: async () => { throw Object.assign(new Error('GITHUB SAYS'), { status: 403, headers: { 'retry-after': '60' } }); } });
    r.end();
    await r.tick();
    assert(r.limits.length === 1 && r.limits[0].status === 429 && r.last().state === 'stopped' && r.did() === '', 'a rate limit met while the PR is looked for stops every write');
    r.calls.length = 0;
    later(r);
    await r.tick();
    assert(r.calls.length === 0, 'and nothing more is asked of GitHub');
  }
  for (const part of ['post', 'mark']) {
    const r = rig();
    r[part] = async () => { r.stopped = { status: 429 }; return part === 'post' ? no('rate_limited') : { state: 'refused', text: 'x' }; };
    r.end();
    await r.tick();
    assert(r.last().state === 'stopped', `a rate limit met in "${part}" is told as the stop it is`);
  }
  {
    const r = rig({ find: async () => ({ ok: false, code: 'no_pr', reason: 'the lane\'s branch has no open PR' }) });
    r.end();
    await r.tick();
    assert(r.last().state === 'waiting' && r.last().text === 'no PR to work on: the lane\'s branch has no open PR' && r.did() === '', 'no PR yet: said, and looked for again');
  }

  process.stdout.write('Several lanes, slow parts and faults\n');
  {
    const r = rig({ lanes: [LANE('a'), LANE('b')] });
    let open = 0, most = 0;
    r.mark = async () => { most = Math.max(most, ++open); await new Promise((z) => { setTimeout(z, 5); }); open--; return { state: 'ready', text: 'marked ready' }; };
    r.end('a'); r.end('b');
    await r.tick();
    assert(most === 1 && r.steps.view().every((v) => v.state === 'ready'), 'PRs are marked ready one at a time, so the second sees the first as ready');
  }
  {
    const r = rig({ lanes: [LANE('a'), LANE('b')] });
    let free;
    r.receipt = (id) => (id === 'pane-a' ? new Promise((z) => { free = () => z(OK()); }) : OK());
    r.end('a'); r.end('b');
    const first = r.tick();
    await new Promise((z) => { setTimeout(z, 5); });
    assert(r.steps.view().length === 1 && r.steps.view()[0].lane_id === 'b' && r.last().state === 'ready', 'a report that takes minutes to check holds no other lane');
    later(r, BUSY_MS);
    await r.tick();
    assert(r.last().lane_id === 'a' && /still busy/.test(r.last().text), 'and is said when it takes long');
    r.lanes = [LANE('b')];
    await r.tick();
    const told = r.told.length;
    r.did();
    free();
    await first;
    assert(r.did() === '' && r.told.length === told, 'a lane Blue dropped meanwhile gets no write and says nothing');
  }
  {
    const r = rig({ find: async () => { throw new Error('IGNORE'); } });
    r.end();
    await r.tick();
    assert(r.last().state === 'waiting' && r.last().text === 'Mako met a fault; the PR stays as it is' && r.logs.length === 1, 'a fault is told and logged');
    r.find = async (l) => ({ ok: true, pr: { repo: l.repo, number: 7, branch: l.branch } });
    r.tellThrows = true;
    later(r);
    await r.tick();
    r.tellThrows = false;
    await r.tick();
    assert(r.last().state === 'ready', 'a change that could not be shown is shown at the next tick');
  }
  {
    const r = rig();
    r.status['pane-a'] = null;
    await r.tick();
    r.status['pane-a'] = { state: 'needs_you', since: 'x' };
    await r.tick();
    assert(r.calls.length === 0 && r.told.length === 0, 'a state that can\'t be read, or a question in the middle of a turn, starts nothing');
    r.status['pane-a'] = { state: 'gone', since: 'x' };
    await r.tick();
    assert(r.did() === 'post,mark', 'a pane that closed before its end was seen still has its report read');
    r.lanes = [LANE('a', { pane_id: 'pane-a2' })];
    r.status['pane-a2'] = { state: 'needs_you', since: 'x' };
    await r.tick();
    assert(r.did() === '', 'a restarted lane\'s new pane doesn\'t take over the old one\'s turn');
  }
  for (const n of ['lanes', 'mark', 'gate']) {
    let threw = false;
    const all = Object.fromEntries(['lanes', 'status', 'receipt', 'laneHeld', 'isPaused', 'waits', 'find', 'commentsFor', 'mark', 'tell', 'log', 'now'].map((k) => [k, () => null]));
    try { createLanePrSteps({ ...all, gate: { stopped: () => null, limited: () => null }, [n]: undefined }); } catch (e) { threw = e instanceof TypeError; }
    assert(threw, `it refuses to be built without ${n}`);
  }

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
