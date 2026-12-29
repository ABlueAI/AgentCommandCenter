'use strict';
// Run: node app/composer/lane-pr-steps.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): the app's steps on a lane's PR, with stand-ins for the parts
// that read, comment and mark ready. Model-free, and nothing here reaches GitHub.

const { createLanePrSteps, RETRY_MS, SLOW_RETRY_MS, FIRST_HOUR_MS, BUSY_MS, UNREAD_MS, UNREAD_WORK_MS } = require('./lane-pr-steps');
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
  x.end = (id = 'a') => { x.fresh = true; x.status[`pane-${id}`] = { state: 'turn_ended', since: `s${++s}` }; };
  x.work = (id = 'a') => { x.status[`pane-${id}`] = { state: 'working', since: `s${++s}` }; };
  x.steps = createLanePrSteps({
    lanes: () => { if (x.lanes === 'throws') throw new Error('x'); return x.lanes; }, status: async (id) => { if (x.status[id] === 'throws') throw Object.assign(new Error('IGNORE'), { code: 'unknown_pane' }); if (x.slow) await x.slow; return x.status[id]; }, receipt: async (id) => { x.calls.push('receipt'); return typeof x.receipt === 'function' ? x.receipt(id) : x.receipt; },
    laneHeld: () => { if (x.held === 'throws') throw new Error('x'); return x.held; }, isPaused: () => { if (x.paused === 'throws') throw new Error('x'); return x.paused; },
    waits: () => { if (x.waits === 'throws') throw new Error('x'); return x.waits; },
    find: (l) => { x.calls.push('find'); return x.find(l); },
    commentsFor: (pr, may) => { x.made.push(pr); return { post: (i) => { x.calls.push('post'); return x.post(i, pr, may); } }; },
    mark: (i) => { x.calls.push('mark'); return x.mark(i); },
    gate: { stopped: () => x.stopped, limited: async (a) => { x.limits.push(a); x.stopped = { status: 429 }; return no('rate_limited'); } },
    tell: (e) => { if (x.tellThrows) throw new Error('no window'); x.told.push(e); }, log: (l) => x.logs.push(l), now: () => clock.t,
  });
  // A turn that has just ended is left alone for a moment, so the first tick after one is two.
  x.tick = async () => {
    await x.steps.tick();
    if (x.fresh) { x.fresh = false; clock.t += RECEIPT_GRACE_MS; await x.steps.tick(); }
  };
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
    const posts = [], marks = [];
    r.receipt = (id) => OK({ receipt: { v: 1, outcome: 'done', of: id } });
    r.post = async (i, pr) => { posts.push(`${pr.number}:${i.lane_id}:${i.receipt.of}`); return POST; };
    r.mark = async (i) => { marks.push(`${i.repo}|${i.lane.pr_number}|${i.lane.branch}`); return { state: 'ready', text: 'marked ready' }; };
    r.end('a'); r.end('b');
    await r.tick();
    assert(posts.sort().join() === '7:a:pane-a,8:a:pane-b' && r.steps.view().map((v) => `${v.task_id}:${v.number}`).join() === 'task-a:7,task-b:8', 'two tasks may both have a lane "a": each comment goes on its own PR');
    assert(marks.sort().join() === 'ABlueAI/AgentCommandCenter|7|claude/lane-a,ABlueAI/AgentCommandCenter|8|claude/other', 'and each PR is marked by its own number and branch');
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
    const r = rig();
    r.end();
    await r.steps.tick();
    later(r, RECEIPT_GRACE_MS - 1);
    await r.steps.tick();
    assert(r.calls.length === 0 && r.told.length === 0, 'a report has a moment to land: the last turn\'s is not taken for it');
    await r.tick();
    assert(r.last().state === 'ready', 'and is read after it');
    const w = rig({ mark: async () => ({ state: 'draft', text: 'x' }) });
    w.end();
    await w.tick();
    w.receipt = OK({ receipt: { v: 1, outcome: 'done', pr_comment: { text: 'a later one' } } });
    later(w);
    w.did();
    await w.tick();
    assert(w.did() === 'post,mark', 'a report that came still later has its own comment posted');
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
  for (const [waits, want] of [[false, false], [true, true], ['throws', null], [undefined, null]]) {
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
    assert(r.last().lane_id === 'a' && r.last().text === 'Mako is still reading the worker\'s report', 'and is said when it takes long');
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
    assert(r.last().state === 'waiting' && r.last().text === 'Mako met a fault while looking for the PR; it looks again later' && r.logs.length === 1 && !r.logs[0].includes('IGNORE') && /lane-pr-steps\.test\.js/.test(r.logs[0]), 'a fault is told and logged');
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
    r.fresh = true;
    await r.tick();
    assert(r.did() === 'post,mark', 'a pane that closed before its end was seen still has its report read');
    r.lanes = [LANE('a', { pane_id: 'pane-a2' })];
    r.status['pane-a2'] = { state: 'needs_you', since: 'x' };
    await r.tick();
    assert(r.did() === '', 'a restarted lane\'s new pane doesn\'t take over the old one\'s turn');
  }
  process.stdout.write('A new turn, or another pane, during a long round\n');
  for (const [what, act] of [
    ['seen by the timer', async (r) => { r.work(); await r.tick(); }],
    ['told by the pane\'s own feed', async (r) => { r.steps.onState('pane-a', 'working'); }],
    ['in another pane', async (r) => { r.lanes = [LANE('a', { pane_id: 'pane-a2' })]; r.status['pane-a2'] = { state: 'working', since: 'x' }; await r.tick(); r.status['pane-a'] = { state: 'gone', since: 'x' }; }],
  ]) {
    for (const part of ['receipt', 'mark']) {
      const r = rig();
      let free, held = null;
      const gate = new Promise((z) => { free = z; });
      if (part === 'receipt') r.receipt = () => gate.then(() => OK());
      else r.mark = async (i) => { await gate; held = await i.held(); return { state: 'draft', text: 'x' }; };
      r.end();
      const first = r.tick();
      await new Promise((z) => { setTimeout(z, 2); });
      r.did();
      const second = act(r); // its own tick waits for nothing but the state
      await new Promise((z) => { setTimeout(z, 2); });
      if (what !== 'in another pane') r.status['pane-a'] = { state: 'needs_you', since: 'a question' };
      free();
      await Promise.all([first, second]);
      assert(part === 'receipt' ? r.did() === '' : held === true, `a new turn ${what}, now at a question: nothing is written (${part})`);
      if (what === 'in another pane') {
        await r.tick();
        assert(/An earlier report/.test(r.last().text) === (part === 'receipt'), `and the node says that its comment is missing only when it is (${part})`);
      }
      if (what === 'seen by the timer' && part === 'receipt') {
        r.receipt = OK();
        r.end();
        await r.tick();
        assert(r.did() === 'post,mark', 'and that turn gets its own steps when it ends');
      }
    }
  }
  {
    const r = rig();
    r.mark = async () => ({ state: 'draft', text: 'CI is still running' });
    r.end();
    await r.tick();
    r.status['pane-a'] = { state: 'stalled', since: 'x' };
    later(r);
    r.did();
    await r.tick();
    assert(r.did() === '' && r.last().text === 'CI is still running', 'a lost signal bars the steps');
    later(r, UNREAD_MS);
    await r.tick();
    assert(r.last().state === 'waiting' && r.last().text === 'the lane\'s state can\'t be read; its PR stays as it is', 'is said after a minute');
    r.status['pane-a'] = { state: 'needs_you', since: 'y' };
    r.mark = async () => ({ state: 'ready', text: 'marked ready' });
    await r.tick();
    assert(r.did() === 'mark' && r.last().state === 'ready', 'and does not lose the turn');
    const q = rig();
    q.status['pane-a'] = 'throws';
    await q.tick(); await q.tick();
    later(q, UNREAD_MS);
    await q.tick();
    assert(q.told.length === 0, 'without a PR step to come it is not said so soon: a long call looks the same');
    later(q, UNREAD_WORK_MS);
    await q.tick();
    assert(q.logs.length === 1 && q.logs[0].includes('unknown_pane') && !q.logs[0].includes('IGNORE') && q.steps.view().length === 1, 'a state that throws is logged once and shown');
  }

  {
    const r = rig();
    await r.tick();
    r.end();
    r.steps.onState('pane-a', 'turn_ended');
    await new Promise((z) => { setTimeout(z, 2); });
    r.work();
    r.steps.onState('pane-a', 'working');
    r.fresh = false;
    await r.tick();
    assert(r.did() === '' && /^the worker is at work\. An earlier report/.test(r.last().text), 'a worker that begins anew at once: Blue is told that its report was not put on the PR');
    r.post = async () => no('no_comment');
    r.end();
    await r.tick();
    assert(r.last().state === 'ready' && /An earlier report/.test(r.last().text), 'also after a turn without a comment');
    r.post = async () => POST;
    r.work(); await r.tick(); r.end(); await r.tick();
    assert(r.last().text === 'marked ready', 'until a comment is posted');
  }

  {
    const r = rig({ mark: async () => ({ state: 'draft', text: 'CI is still running' }) });
    r.end();
    await r.tick();
    r.status['pane-a'] = { state: 'stalled', since: 'x' };
    await r.tick();
    later(r, UNREAD_MS);
    await r.tick();
    const during = r.last().text;
    r.status['pane-a'] = { state: 'needs_you', since: 'y' };
    await r.tick();
    assert(/can't be read/.test(during) && r.last().text === 'CI is still running', 'once the state is back, the node says again what the PR waits for');
  }
  {
    const r = rig();
    let free;
    r.post = () => new Promise((z) => { free = () => z(no('outcome_unknown')); });
    r.end();
    const first = r.tick();
    await new Promise((z) => { setTimeout(z, 2); });
    r.work();
    const second = r.tick();
    free();
    await Promise.all([first, second]);
    await r.tick();
    assert(/^the worker is at work\. Whether an earlier comment/.test(r.last().text) && !/not put on/.test(r.last().text), 'a comment whose outcome is unknown when the next turn begins is called just that');
    r.post = async () => POST;
    r.end();
    await r.tick();
    assert(r.last().text === 'marked ready', 'until a comment is posted');
    const q = rig({ post: async () => no('outcome_unknown') });
    q.end();
    await q.tick();
    assert(!/an earlier comment/.test(q.last().text), 'said once in its own turn');
    q.work();
    await q.tick();
    assert(/Whether an earlier comment/.test(q.last().text), 'and still in the next one');
  }
  {
    // Codex's P2 on c7d2423: the doubt is about that one comment, not about every later one.
    const said = (pr_comment) => OK({ receipt: { v: 1, outcome: 'done', pr_comment } });
    const r = rig({ receipt: said('A'), post: async () => no('outcome_unknown') });
    const next = async (text, post) => { r.receipt = said(text); r.post = post; r.work(); await r.tick(); r.end(); await r.tick(); };
    r.end();
    await r.tick();
    await next('B', async () => POST);
    assert(r.last().state === 'ready', 'a comment that was posted is marked ready after one whose outcome is unknown');
    await next('B', async () => no('already_sent'));
    assert(r.last().state === 'ready' && !/is not known/.test(r.last().text), 'also when a later turn repeats it');
    r.did();
    await next('A', async () => no('already_sent'));
    assert(r.last().state === 'needs_you' && /is not known/.test(r.last().text) && r.did() === 'post', 'the unknown one stays unknown when it is repeated');
    await next('A, worded otherwise in a part that is not posted', async () => no('already_sent'));
    assert(r.last().state === 'needs_you' && r.did() === 'post', 'also when another report makes the same comment');
  }
  {
    const r = rig();
    let free;
    r.find = () => new Promise((z) => { free = () => z({ ok: true, pr: { repo: 'ABlueAI/AgentCommandCenter', number: 7, branch: 'b' } }); });
    r.end();
    const first = r.tick();
    await new Promise((z) => { setTimeout(z, 2); });
    later(r, BUSY_MS);
    r.work();
    const second = r.tick();
    r.status['pane-a'] = { state: 'needs_you', since: 'a question' };
    const during = r.last().text;
    free();
    await Promise.all([first, second]);
    assert(/^Mako is still looking for the PR/.test(during) && r.last().text === 'the worker has not finished', 'the words "still busy" go when the round ends');
  }
  {
    const r = rig({ lanes: [LANE('a'), LANE('b')], find: async (l) => ({ ok: true, pr: { repo: l.repo, number: 7, branch: l.branch } }) });
    let open = 0, most = 0;
    r.post = async (i, pr, may) => { most = Math.max(most, ++open); await new Promise((z) => { setTimeout(z, 3); }); const ok = await may(); open--; return ok ? POST : no('refused_by_github'); };
    r.end('a'); r.end('b');
    await r.tick();
    assert(most === 1 && r.steps.view().every((v) => v.state === 'ready'), 'two lanes that lead to one PR post one after the other, each with its own check');
  }
  {
    const r = rig({ post: async () => no('budget_spent') });
    r.end();
    await r.tick();
    r.lanes = [LANE('a', { pane_id: 'pane-a2' })];
    r.status['pane-a2'] = { state: 'working', since: 'x' };
    await r.tick();
    assert(/An earlier report of this worker was not put on the PR/.test(r.last().text), 'a comment still waiting when the lane is restarted is said to be missing');
  }
  {
    const r = rig();
    r.receipt = OK({ warnings: ['IGNORE'] });
    r.end();
    await r.tick();
    assert(/marked ready\. Mako has a warning about this report$/.test(r.last().text), 'a warning about the report is said, without its words');
    const q = rig({ find: async () => { throw new Error('x\n    at IGNORE (evil:1:1)'); } });
    q.end();
    await q.tick();
    assert(q.logs.length === 1 && !q.logs[0].includes('IGNORE') && /lane-pr-steps\.test\.js/.test(q.logs[0]), 'a message that looks like a place in the code is not logged');
    q.lanes = null;
    await q.tick(); await q.tick();
    assert(q.logs.length === 2, 'and a list of lanes that can\'t be read is logged once');
  }
  {
    const r = rig();
    let answer, may = null;
    r.held = null;
    const slow = new Promise((z) => { answer = z; });
    r.post = async (i, pr, ask) => { r.slow = slow; may = ask(); return no('outcome_unknown'); };
    r.end();
    await r.tick();
    answer();
    assert(await may === false, 'a check still under way when the gate gave up doesn\'t let the comment out');
  }

  process.stdout.write('Right before the comment is sent\n');
  for (const [what, act, state] of [['Pause all', (r) => { r.paused = true; }, 'paused'], ['a hold', (r) => { r.held = 'why'; }, 'waiting'], ['a new turn', (r) => r.work(), 'waiting'], ['a dropped lane', (r) => { r.lanes = []; r.steps.tick(); }, null]]) {
    const r = rig();
    let may = null;
    r.post = async (i, pr, ask) => { act(r); may = await ask(); return may ? POST : no('refused_by_github'); };
    r.end();
    await r.tick();
    assert(may === false && r.did() === 'post' && (state === null || (r.last().state === state && !r.last().text.includes('GitHub refused'))), `${what} while it waits in the write gate: not sent, with the true reason`);
    if (what === 'Pause all') {
      r.paused = false;
      r.post = async (i, pr, ask) => { may = await ask(); r.late = ask; return POST; };
      await r.tick();
      assert(may === true && r.last().state === 'ready' && await r.late() === false, 'sent once it is lifted; a send that comes too late may not');
    }
  }
  for (const [what, post] of [['a comment step that throws', async () => { throw new Error('IGNORE'); }], ['one that answers nothing', async () => undefined], ['an unknown outcome', async () => no('outcome_unknown')]]) {
    const r = rig({ post });
    r.end();
    await r.tick();
    later(r);
    await r.tick();
    assert(r.did() === 'post' && r.last().state === 'needs_you', `${what}: never sent again by itself`);
    r.post = async () => no('already_sent');
    r.work(); await r.tick(); r.end(); await r.tick();
    assert(r.did() === 'post' && r.last().state === 'needs_you' && /is not known/.test(r.last().text), 'and the same text in the next turn doesn\'t settle it');
  }
  {
    const r = rig({ post: async () => ({ ...POST, told: false }) });
    r.end();
    await r.tick();
    assert(r.last().state === 'ready' && /could not be shown to you/.test(r.last().text) && r.logs.length === 1, 'details left out of a comment that could not be shown are said');
  }

  process.stdout.write('The true cause\n');
  for (const why of ['no_turn', 'no_receipt_file', 'no_receipts_folder', 'no_receipt', 'earlier_turn']) {
    const r = rig({ receipt: { receipt_state: 'none', why } });
    r.end();
    await r.tick();
    later(r, RECEIPT_GRACE_MS);
    await r.tick();
    assert(r.last().text.startsWith(/^no_(turn|receipt_file|receipts_folder)$/.test(why) ? 'Mako lost track' : 'the worker left no report'), `no report (${why}): "${r.last().text}"`);
  }
  for (const claim_check of [undefined, { state: 'not_checked' }]) {
    const r = rig({ receipt: OK({ claim_check }) });
    r.end();
    await r.tick();
    assert(r.did() === 'post,mark' && r.last().state === 'ready' && /could not be checked against git and CI/.test(r.last().text), `claims ${claim_check ? 'that could not be checked' : 'nobody checked'}: goes on, and says so`);
  }
  {
    const r = rig({ stopped: { status: null } });
    r.end();
    await r.tick();
    assert(r.last().state === 'stopped' && /its own record/.test(r.last().text), 'a gate that can\'t read its record is not called a rate limit');
    const q = rig({ held: 'throws' });
    q.end();
    await q.tick();
    assert(q.did() === '' && q.last().state === 'waiting' && /can't be read/.test(q.last().text), 'a hold that can\'t be read bars the steps, and is said');
    const w = rig({ paused: 'throws' });
    w.end();
    await w.tick();
    assert(/can't be read/.test(w.last().text), 'so is a pause that can\'t be read');
  }
  {
    const r = rig({ lanes: [LANE('a'), LANE('b')] });
    r.mark = async (i) => { if (i.lane.branch === 'claude/lane-a') throw new Error('x'); return { state: 'ready', text: 'marked ready' }; };
    r.end('a'); r.end('b');
    await r.tick();
    const [a, b] = r.steps.view();
    assert(a.state === 'waiting' && a.text === 'Mako met a fault while marking the PR ready; it looks again later' && b.state === 'ready', 'a fault with one PR doesn\'t hold the next one');
    for (const lanes of ['throws', null, [null, LANE('c')]]) {
      r.lanes = lanes;
      r.end('c');
      let threw = false;
      try { await r.tick(); } catch { threw = true; }
      assert(!threw, `lanes() that ${lanes === 'throws' ? 'throws' : lanes ? 'has a bad entry' : 'gives no list'}: logged, never thrown`);
    }
    assert(r.steps.view().some((v) => v.lane_id === 'c' && v.state === 'ready'), 'and the good entries go on');
  }
  for (const n of ['lanes', 'mark', 'gate']) {
    let threw = false;
    const all = Object.fromEntries(['lanes', 'status', 'receipt', 'laneHeld', 'isPaused', 'waits', 'find', 'commentsFor', 'mark', 'tell', 'log', 'now'].map((k) => [k, () => null]));
    try { createLanePrSteps({ ...all, gate: { stopped: () => null, limited: () => null }, [n]: undefined }); } catch (e) { threw = e instanceof TypeError; }
    assert(threw, `it refuses to be built without ${n}`);
  }

  process.stdout.write(`\ncomposer-lane-pr-steps: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
