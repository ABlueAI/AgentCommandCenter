'use strict';
// Run: node app/composer/lane-pr-record.test.js
// S80 part 3 (V14 item 3): which PR is a lane's own (lane-pr-record.js), on the real event log in a
// temporary folder and a stand-in GitHub. No live call.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLanePrRecord, REASONS } = require('./lane-pr-record');
const { createEventLog } = require('./event-log');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; } else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)})`}`);

const REPO = 'ABlueAI/AgentCommandCenter';
const A = { task_id: 'task-1', lane_id: 'a' };
const LANE = { ...A, repo: REPO, branch: 'agent/mk-1' };
const pr = (over = {}) => ({ number: 7, state: 'open', user: { login: 'ABlueAgent' }, head: { ref: 'agent/mk-1', repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } }, ...over });
const answer = (data, over = {}) => ({ status: 200, headers: {}, message: '', data, ...over });

const dirs = [];
function rig(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-pr-'));
  dirs.push(dir);
  const log = createEventLog({ dir });
  log.readBack();
  const r = { calls: [], reply, log, dir };
  r.make = (append) => createLanePrRecord({ call: async (p) => { r.calls.push(p); return typeof r.reply === 'function' ? r.reply(p) : r.reply; }, append: append || log.append });
  r.records = () => createEventLog({ dir }).readBack().records;
  r.prs = r.make();
  return r;
}
async function threw(p) { try { await p; return null; } catch (e) { return e; } }

(async () => {
  process.stdout.write('\nThe one open PR of the lane\'s branch is the lane\'s\n');
  {
    const r = rig(answer([pr()]));
    eq(r.prs.opened(LANE), { ok: true }, 'a lane with its repository and branch is followed');
    eq(r.prs.prOf(A), null, 'it has no PR before GitHub was read');
    eq(await r.prs.find(A), { ok: true, pr: { repo: REPO, number: 7, branch: 'agent/mk-1' } }, 'its PR is found');
    eq(r.calls, [`/repos/${REPO}/pulls?state=open&head=ABlueAI%3Aagent%2Fmk-1&per_page=100`], 'GitHub was asked for that branch only');
    const last = r.records().pop();
    eq([last.kind, last.task_id, last.lane_id, last.repo, last.branch, last.number], ['lane_pr', 'task-1', 'a', REPO, 'agent/mk-1', 7], 'the event log holds it');
    r.reply = answer([pr({ number: 8 })]);
    eq((await r.prs.find(A)).pr.number, 7, 'a recorded number is never swapped for another PR of the branch');
    eq([r.calls.length, r.records().length], [1, 1], 'and GitHub is not asked, nor the log written, again');
    eq(r.prs.forTask('task-1')('a').number, 7, 'forTask gives the lookup lane-pr-comment.js takes');
    eq([r.prs.forTask('task-2')('a'), r.prs.prOf(null), r.prs.prOf({ task_id: 'task-1' })], [null, null, null], 'another task\'s lane "a" has none, nor has a lane without a name');
  }
  {
    const r = rig(answer([pr({ user: { login: 'mako-agents[bot]' }, head: { ref: 'agent/mk-1', repo: { full_name: REPO.toLowerCase() } } })]));
    r.prs.opened(LANE);
    assert((await r.prs.find(A)).ok, 'the GitHub App\'s PR counts, and GitHub\'s names ignore case');
  }

  process.stdout.write('\nAnything else is no PR, with the reason, and nothing is recorded\n');
  const fork = { ref: 'agent/mk-1', repo: { full_name: 'someone/AgentCommandCenter' } };
  for (const [what, reply, code] of [
    ['no open PR', answer([]), 'no_pr'],
    ['two open PRs', answer([pr(), pr({ number: 8 })]), 'several_prs'],
    ['a PR to another branch', answer([pr({ base: { ref: 'agent/mk-2', repo: { full_name: REPO } } })]), 'other_base'],
    ['a PR opened by Blue\'s login', answer([pr({ user: { login: 'ABlueAI' } })]), 'not_agent'],
    ['a PR opened by a stranger', answer([pr({ user: { login: 'stranger' } })]), 'not_agent'],
    ['a PR with no author', answer([pr({ user: null })]), 'not_agent'],
    ['a PR from a fork', answer([pr({ head: fork })]), 'unread'],
    ['a PR whose fork was deleted', answer([pr({ head: { ref: 'agent/mk-1', repo: null } })]), 'unread'],
    ['every open PR, as GitHub answers a filter it does not know', answer([pr(), pr({ number: 9, head: { ref: 'other', repo: { full_name: REPO } } })]), 'unread'],
    ['a closed PR', answer([pr({ state: 'closed' })]), 'unread'],
    ['a number that is not one', answer([pr({ number: '7' })]), 'unread'],
    ['a base in another repository', answer([pr({ base: { ref: 'main', repo: { full_name: 'x/y' } } })]), 'unread'],
    ['an answer that is not a list', answer({ message: 'hi' }), 'unread'],
    ['a list with a hole', answer([null]), 'unread'],
    ['HTTP 500', answer([pr()], { status: 500 }), 'unread'],
    ['HTTP 403 without a limit', answer(undefined, { status: 403, message: 'Resource not accessible' }), 'unread'],
    ['nothing', undefined, 'unread'],
    ['no answer', () => { throw Object.assign(new Error('secret words'), { code: 'no_answer' }); }, 'unread'],
  ]) {
    const r = rig(reply);
    r.prs.opened(LANE);
    const f = await r.prs.find(A);
    assert(f.ok === false && f.code === code && f.reason.startsWith(REASONS[code]) && !/secret|hi\b/.test(f.reason), `${what}: ${code}${f.code === code ? '' : ` (got ${f.code})`}`);
    assert(r.records().length === 0 && r.prs.prOf(A) === null, `${what}: nothing recorded`);
  }
  {
    const r = rig(answer([]));
    r.prs.opened(LANE);
    await r.prs.find(A);
    r.reply = answer([pr()]);
    assert((await r.prs.find(A)).ok, 'a PR opened later is found at the next look');
    eq((await r.prs.find({ task_id: 'task-1', lane_id: 'b' })).code, 'no_lane', 'a lane Mako made no branch for has no PR');
    eq((await r.prs.find()).code, 'no_lane', 'nor has no lane at all');
  }

  process.stdout.write('\nA rate limit is thrown, so that the write gate can stop\n');
  for (const [what, reply] of [
    ['429', answer(null, { status: 429 })],
    ['403 with a retry-after', answer(null, { status: 403, headers: new Map([['retry-after', '60']]) })],
    ['403 with none left', answer(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } })],
    ['403 that says so', answer(null, { status: 403, message: 'You have exceeded a secondary rate limit' })],
    ['a call that throws it', () => { throw Object.assign(new Error('rate limit'), { status: 429, headers: {} }); }],
  ]) {
    const r = rig(reply);
    r.prs.opened(LANE);
    const e = await threw(r.prs.find(A));
    assert(e && (e.status === 429 || e.status === 403) && e.headers !== undefined, `${what}: thrown, with GitHub's status and headers`);
    r.reply = answer([pr()]);
    assert((await r.prs.find(A)).ok, `${what}: a later look works`);
  }

  process.stdout.write('\nWhich lanes are followed\n');
  {
    const r = rig(answer([pr()]));
    for (const [what, over] of [['main', { branch: 'main' }], ['Master', { branch: 'Master' }], ['a branch that climbs', { branch: 'agent/../main' }], ['a branch with "&"', { branch: 'a&state=all' }],
      ['no branch', { branch: undefined }], ['the rail\'s name', { repo: 'AgentCommandCenter' }], ['a repository that climbs', { repo: 'ABlueAI/..' }], ['a bad lane id', { lane_id: 'A b' }], ['no task', { task_id: undefined }]]) {
      eq(r.prs.opened({ ...LANE, ...over }).code, 'bad_lane', `${what} is refused`);
    }
    eq(r.prs.opened().code, 'bad_lane', 'nothing is refused');
    r.prs.opened(LANE);
    eq(r.prs.opened({ ...LANE, lane_id: 'b' }).code, 'branch_taken', 'two lanes never share a branch');
    await r.prs.find(A);
    r.prs.opened(LANE);
    eq(r.prs.prOf(A).number, 7, 'the same branch told again keeps its PR');
    r.prs.opened({ ...LANE, branch: 'agent/mk-2' });
    eq(r.prs.prOf(A), null, 'another branch for the lane forgets the PR of the one before');
  }
  {
    let let1;
    const r = rig(() => new Promise((res) => { let1 = () => res(answer([pr()])); }));
    r.prs.opened(LANE);
    const both = [r.prs.find(A), r.prs.find(A)];
    let1();
    const got = await Promise.all(both);
    assert(got.every((g) => g.ok) && r.calls.length === 1 && r.records().length === 1, 'asked twice at once: one read, one record');
    const s = rig(() => new Promise((res) => { let1 = () => res(answer([pr()])); }));
    s.prs.opened(LANE);
    const f = s.prs.find(A);
    s.prs.opened({ ...LANE, branch: 'agent/mk-2' });
    let1();
    eq([(await f).code, s.records().length, s.prs.prOf(A)], ['moved', 0, null], 'a branch that changed during the read: the old PR is not recorded');
  }

  process.stdout.write('\nA record that can\'t be written is no record\n');
  for (const [what, append] of [['refused', () => ({ ok: false, reason: 'the event log could not be written (ENOSPC)' })], ['a throw', () => { throw Object.assign(new Error('x'), { code: 'EIO' }); }], ['no answer', () => undefined]]) {
    const r = rig(answer([pr()]));
    const prs = r.make(append);
    prs.opened(LANE);
    const f = await prs.find(A);
    assert(f.code === 'not_saved' && prs.prOf(A) === null, `${what}: not_saved, and the lane has no PR`);
  }

  process.stdout.write('\nAfter a restart\n');
  {
    const r = rig(answer([pr()]));
    r.prs.opened(LANE);
    await r.prs.find(A);
    const intent = (action, lane) => ({ kind: 'intent', action, task_id: 'task-1', lane_id: lane, provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1 });
    const again = () => { const p = r.make(); p.restore(r.records()); return p; };
    eq(again().prOf(A), { repo: REPO, number: 7, branch: 'agent/mk-1' }, 'the PR comes back from the event log');
    assert(r.log.append(intent('start', 'b')).ok && r.log.append(intent('resume', 'a')).ok, '(another lane starts, this one resumes)');
    eq(again().prOf(A).number, 7, 'another lane\'s start and the lane\'s own resume keep it');
    const kept = again();
    kept.opened(LANE);
    eq(kept.prOf(A).number, 7, 'the same branch told again after the restart keeps it');
    r.log.append(intent('start', 'a'));
    eq(again().prOf(A), null, 'a lane started anew has a new branch, so no PR yet');
    r.log.append({ kind: 'lane_pr', ...LANE, number: 9 });
    eq(again().prOf(A).number, 9, 'the newest record counts');
    r.log.append({ kind: 'drop', ...A, by: 'blue' });
    eq(again().prOf(A), null, 'a task Blue dropped is no longer followed');
    const none = r.make();
    none.restore(undefined);
    eq(none.prOf(A), null, 'no records at all: no PR');
  }
  assert((() => { try { createLanePrRecord({ call() {} }); return false; } catch (e) { return e instanceof TypeError; } })(), 'a missing part is refused at once');

  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  process.stdout.write(`\nlane-pr-record.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
