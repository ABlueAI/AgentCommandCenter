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
const LANE = { task_id: 'task-1', lane_id: 'a', repo: REPO, branch: 'agent/mk-1' };
const TWIN = { ...LANE, branch: 'agent/mk-2' }; // the same task and lane ids, from another plan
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
    eq(r.prs.prOf(LANE), null, 'it has no PR before GitHub was read');
    eq(await r.prs.find(LANE), { ok: true, pr: { repo: REPO, number: 7, branch: 'agent/mk-1' } }, 'its PR is found');
    eq(r.calls, [`/repos/${REPO}/pulls?state=open&head=ABlueAI%3Aagent%2Fmk-1&per_page=100`], 'GitHub was asked for that branch only');
    const last = r.records().pop();
    eq([last.kind, last.task_id, last.lane_id, last.repo, last.branch, last.number], ['lane_pr', 'task-1', 'a', REPO, 'agent/mk-1', 7], 'the event log holds it');
    r.reply = answer([pr({ number: 8 })]);
    eq((await r.prs.find(LANE)).pr.number, 7, 'a recorded number is never swapped for another PR of the branch');
    eq([r.calls.length, r.records().length], [1, 1], 'and GitHub is not asked, nor the log written, again');
    eq([r.prs.prOf({ ...LANE, repo: REPO.toLowerCase() }).number, r.prs.prOf(null), r.prs.prOf({ task_id: 'task-1', lane_id: 'a' })], [7, null, null], 'GitHub\'s names ignore case; a lane without its branch has none');
  }
  {
    const r = rig(answer([pr({ user: { login: 'mako-agents[bot]' }, head: { ref: 'agent/mk-1', repo: { full_name: REPO.toLowerCase() } } })]));
    assert((await r.prs.find(LANE)).ok, 'the GitHub App\'s PR counts, and GitHub\'s names ignore case');
  }

  process.stdout.write('\nAnything else is no PR, with the reason, and nothing is recorded\n');
  const fork = { ref: 'agent/mk-1', repo: { full_name: 'someone/AgentCommandCenter' } };
  for (const [what, reply, code, detail] of [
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
    ['no answer', () => { throw Object.assign(new Error('secret words'), { code: 'no_answer' }); }, 'unread', 'no answer: no_answer'],
    ['a fault with words for a code', () => { throw Object.assign(new Error('x'), { code: 'secret words' }); }, 'unread', 'no answer: error'],
    ['a fault of Mako\'s own', () => { throw new TypeError('secret'); }, 'unread', 'no answer: TypeError'],
    ['a thrown 401', () => { throw Object.assign(new Error('secret'), { status: 401, headers: {} }); }, 'unread', 'GitHub answered 401'],
    ['a thrown 403 without a limit', () => { throw Object.assign(new Error('Resource not accessible'), { status: 403, headers: {} }); }, 'unread', 'GitHub answered 403'],
  ]) {
    const r = rig(reply);
    const f = await r.prs.find(LANE);
    assert(f.ok === false && f.code === code && f.reason.startsWith(REASONS[code]) && !/secret|hi\b/.test(f.reason) && (!detail || f.reason.includes(detail)), `${what}: ${code}${f.code === code ? '' : ` (got ${f.code})`}`);
    assert(r.records().length === 0 && r.prs.prOf(LANE) === null, `${what}: nothing recorded`);
  }
  {
    const r = rig(answer([]));
    await r.prs.find(LANE);
    r.reply = answer([pr()]);
    assert((await r.prs.find(LANE)).ok, 'a PR opened later is found at the next look');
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
    const e = await threw(r.prs.find(LANE));
    assert(e && (e.status === 429 || e.status === 403) && e.headers !== undefined, `${what}: thrown, with GitHub's status and headers`);
    r.reply = answer([pr()]);
    assert((await r.prs.find(LANE)).ok, `${what}: a later look works`);
  }

  process.stdout.write('\nWhich lanes have a PR at all\n');
  {
    const r = rig(answer([pr()]));
    for (const [what, over] of [['main', { branch: 'main' }], ['Master', { branch: 'Master' }], ['a branch that climbs', { branch: 'agent/../main' }], ['a branch with "&"', { branch: 'a&state=all' }],
      ['no branch', { branch: undefined }], ['the rail\'s name', { repo: 'AgentCommandCenter' }], ['a repository that climbs', { repo: 'ABlueAI/..' }], ['a bad lane id', { lane_id: 'A b' }], ['no task', { task_id: undefined }]]) {
      eq((await r.prs.find({ ...LANE, ...over })).code, 'bad_lane', `${what} is refused`);
    }
    eq([(await r.prs.find()).code, r.calls.length], ['bad_lane', 0], 'so is no lane at all, and GitHub was never asked');
  }
  {
    const r = rig((p) => answer(p.includes('mk-2') ? [pr({ number: 8, head: { ref: 'agent/mk-2', repo: { full_name: REPO } } })] : [pr()]));
    await Promise.all([r.prs.find(LANE), r.prs.find(TWIN)]);
    eq([r.prs.prOf(LANE).number, r.prs.prOf(TWIN).number], [7, 8], 'two plans with the same task and lane ids: each lane has its own branch\'s PR');
    const other = { ...LANE, lane_id: 'b', repo: REPO.toLowerCase() };
    eq([(await r.prs.find(other)).code, r.prs.prOf(other)], ['branch_taken', null], 'another lane never gets the PR of this one\'s branch');
  }
  {
    let let1;
    const r = rig(() => new Promise((res) => { let1 = () => res(answer([pr()])); }));
    const both = [r.prs.find(LANE), r.prs.find(LANE)];
    eq([(await r.prs.find({ ...LANE, lane_id: 'b' })).code, r.prs.prOf(LANE)], ['branch_taken', null], 'nor while it is being read');
    let1();
    const got = await Promise.all(both);
    assert(got.every((g) => g.ok) && r.calls.length === 1 && r.records().length === 1, 'asked twice at once: one read, one record');
  }

  process.stdout.write('\nA record that can\'t be written is no record\n');
  for (const [what, append] of [['refused', () => ({ ok: false, reason: 'the event log could not be written (ENOSPC)' })], ['a throw', () => { throw Object.assign(new Error('x'), { code: 'EIO' }); }], ['no answer', () => undefined]]) {
    const r = rig(answer([pr()]));
    const prs = r.make(append);
    const f = await prs.find(LANE);
    assert(f.code === 'not_saved' && prs.prOf(LANE) === null, `${what}: not_saved, and the lane has no PR`);
  }

  process.stdout.write('\nAfter a restart\n');
  {
    const r = rig(answer([pr()]));
    await r.prs.find(LANE);
    const again = () => { const p = r.make(); p.restore(r.records()); return p; };
    eq(again().prOf(LANE), { repo: REPO, number: 7, branch: 'agent/mk-1' }, 'the PR comes back from the event log');
    eq([again().prOf(TWIN), (await again().find({ ...LANE, lane_id: 'b' })).code], [null, 'branch_taken'], 'only for that lane and that branch');
    r.log.append({ kind: 'lane_pr', ...LANE, number: 9 });
    eq(again().prOf(LANE).number, 7, 'the first record of a branch stays');
    const s = rig(answer([]));
    await s.prs.find(LANE);
    s.reply = answer([pr()]);
    const later = s.make();
    later.restore(s.records());
    assert((await later.find(LANE)).ok, 'a PR not found before the restart is found after it');
    const none = r.make();
    none.restore(undefined);
    none.restore([null, { kind: 'lane_pr' }, { kind: 'pause' }]);
    eq(none.prOf(LANE), null, 'no records at all: no PR');
  }
  assert((() => { try { createLanePrRecord({ call() {} }); return false; } catch (e) { return e instanceof TypeError; } })(), 'a missing part is refused at once');

  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  process.stdout.write(`\nlane-pr-record.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
