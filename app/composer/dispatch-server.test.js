'use strict';
// Run: node app/composer/dispatch-server.test.js
//
// S77: the dispatch core (dispatch-server.js) on the real Claude adapter (adapters.js), the real
// event log and the real checked send path, with a fake launcher and fake panes. Model-free: every
// check runs before anything happens (nothing launches or is typed when a check refuses); tier gates;
// the model rule; the lane check; the 3-agent count; the injection guard (a receipt read in the turn
// stops anything above Tier 1 until Blue approves again); pause all (nothing new starts, working
// panes get Esc, nothing is killed); interrupt is Esc only; token identity (one Composer can't reach
// another's panes, and a tool call can't name its caller); a write outside the lane stops it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore, createTokenRegistry, toLanePath } = require('./dispatch-server');
const contracts = require('./contracts');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-dispatch-'));
let n = 0;

function rig(opts) {
  const o = opts || {};
  const dir = path.join(tmpRoot, `case-${++n}`);
  const log = createEventLog({ dir });
  log.readBack();
  const launches = [];
  const writes = [];
  const live = new Map();
  let panes = 0, sids = 0, ids = 0;
  const adapter = createClaudeAdapter({
    log,
    records: [],
    launch: async (req) => {
      launches.push(req);
      const id = `pane-${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: '2026-12-08T01:00:00Z', model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    write: (id, data) => {
      writes.push([id, data]);
      const p = live.get(id);
      if (!p) return { ok: false, reason: 'pty-missing' };
      if (data.startsWith('\u001b[200~') && o.submitWorks !== false) p.state = 'working';
      return { ok: true };
    },
    status: (id) => live.get(id) || null,
    lastMessage: (id) => (o.lastMessage ? o.lastMessage(id) : undefined),
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`,
    isPaused: () => false,
  });
  const events = [];
  const sendPath = createSendPath({ write: (id, d) => adapter && writesRaw(id, d), sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: (i) => events.push({ type: 'not_delivered', ...i }) });
  function writesRaw(id, d) { writes.push([id, d]); return live.has(id) ? { ok: true } : { ok: false, reason: 'gone' }; }
  let clock = Date.parse('2026-12-08T08:00:00Z');
  const core = createDispatchCore({
    log,
    adapters: { claude: adapter },
    repos: () => ['AgentCommandCenter'],
    sendPath,
    sleep: async (ms) => { clock += ms; if (o.onSleep) o.onSleep(live); },
    now: () => new Date(clock),
    randomId: () => `id${++ids}`,
    onEvent: (e) => events.push(e),
    worktreeOf: () => (o.worktree || '/w/AgentCommandCenter'),
    ...(o.phraseGate ? { phraseGate: o.phraseGate } : {}),
  });
  const records = () => createEventLog({ dir }).readBack().records;
  return { core, live, launches, writes, events, records, log };
}

const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief', ...o });
const PLAN = (lanes, o) => ({ task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes, ...o });
const BRIEF = { brief: 'x'.repeat(220), done_checks: ['the tests pass'] };
const refused = (r, code) => r && r.refusal && r.refusal.code === code;

async function plan(core, caller, lanes, o) {
  const r = await core.handle(caller, 'propose_plan', PLAN(lanes, o));
  if (!r.ok) throw new Error(`propose_plan refused: ${JSON.stringify(r.refusal)}`);
  return r.ok.plan_id;
}

async function main() {
  process.stdout.write('Plans\n');
  {
    const { core, launches } = rig();
    const r = await core.handle('composer-1', 'propose_plan', PLAN([LANE(), LANE({ lane_id: 'l2', files: ['app/a.js'] })]));
    assert(r.ok && r.ok.state === 'proposed' && r.ok.lane_check.ok === false && r.ok.lane_check.conflicts[0].files[0] === 'app/a.js', 'propose_plan returns the card with the lane check\'s conflict');
    assert(launches.length === 0, 'proposing starts nothing');
    assert(refused(await core.handle('composer-1', 'start_pane', { plan_id: r.ok.plan_id, lane_id: 'l1' }), 'lane_conflict'), 'a plan whose lane check failed starts nothing');
    assert(refused(await core.handle('composer-1', 'propose_plan', PLAN([LANE()], { repo: 'SomeoneElse' })), 'unknown_repo'), 'a repo not on the rail is refused');
    assert(refused(await core.handle('composer-1', 'propose_plan', PLAN([LANE({ model: 'haiku-5.5' })])), 'model_not_allowed'), 'a plan with Haiku is refused');
    assert(refused(await core.handle('composer-1', 'propose_plan', PLAN([LANE({ model: 'fable-5.2' })])), 'model_not_allowed'), 'a plan with Fable is refused');
    assert(refused(await core.handle('composer-1', 'propose_plan', PLAN([LANE({ tier: 2, files: ['.claude/settings.json'] })])), 'launcher_guard_denied'), 'a Tier 2 lane writing .claude/ is refused at the plan');
    assert(refused(await core.handle('composer-1', 'propose_plan', { ...PLAN([LANE()]), caller_id: 'composer-2' }), 'invalid_arguments'), 'a call naming its caller is refused by the strict schema (identity is the token, never an argument)');
    assert(refused(await core.handle('composer-1', 'no_such_tool', {}), 'invalid_arguments'), 'an unknown tool is refused');
  }

  process.stdout.write('Tiers and the model rule at start\n');
  {
    const { core, launches } = rig();
    const id = await plan(core, 'c1', [LANE(), LANE({ lane_id: 'l2', files: ['b.js'], tier: 2 }), LANE({ lane_id: 'l3', files: ['c.js'], tier: 3 }), LANE({ lane_id: 'l4', files: ['d.js'], effort: 'max' })]);
    const s1 = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    assert(s1.ok && s1.ok.state === 'starting' && s1.ok.tier === 1 && launches.length === 1, 'Tier 1 starts by itself');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' }), 'lane_conflict'), 'the same lane can\'t be started twice');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' }), 'tier_needs_start') && launches.length === 1, 'Tier 2 waits for "start" and launches nothing');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l2', kind: 'start' });
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' })).ok && launches.length === 2, 'Tier 2 starts after Blue\'s "start"');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l3', kind: 'start' });
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' }), 'phrase_check_unavailable') && launches.length === 2, 'Tier 3 is refused until the safe-phrase check exists (S79), even after "start"');
  }
  {
    const { core, launches } = rig();
    const id = await plan(core, 'c1', [LANE({ effort: 'max' })]);
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' }), 'model_needs_ask') && launches.length === 0, 'Opus 5.5 at max asks first and launches nothing');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'max' });
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok, 'it starts once Blue approved max');
  }
  {
    let asked = 0;
    const { core } = rig({ phraseGate: (p, l) => { asked++; return l === 'l1'; } });
    const id = await plan(core, 'c1', [LANE({ tier: 3 })]);
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok && asked === 1, 'Tier 3 starts when S79\'s phrase check says yes for that lane');
  }
  {
    const { core } = rig();
    let t = null;
    try { core.approve({ caller_id: 'c1', plan_id: 'plan-nope', lane_id: null, kind: 'start' }); } catch (e) { t = e; }
    assert(t && t.code === 'unknown_plan', 'approving an unknown plan is refused');
    assert(!contracts.TOOL_NAMES.some((x) => /approve|phrase|resume|kill|allow|deny/.test(x)), 'no dispatch tool can approve, take the phrase, resume all, kill, or answer a permission prompt');
  }

  process.stdout.write('3-agent count and lane order\n');
  {
    const { core, launches, live } = rig();
    const lanes = ['a', 'b', 'c', 'd'].map((x) => LANE({ lane_id: x, files: [`${x}.js`] }));
    const id = await plan(core, 'c1', lanes);
    for (const x of ['a', 'b', 'c']) await core.handle('c1', 'start_pane', { plan_id: id, lane_id: x });
    assert(launches.length === 3, 'three lanes start');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'd' }), 'agent_cap_reached') && launches.length === 3, 'a fourth agent in the task is refused');
    live.get('pane-1').state = 'gone';
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'd' })).ok, 'once one has gone, the next may start');
  }
  {
    const { core, live } = rig();
    const id = await plan(core, 'c1', [LANE({ lane_id: 'a', files: ['x.js'] }), LANE({ lane_id: 'b', files: ['x.js'], after: ['a'] })]);
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'a lane can\'t start before the lane it waits for has started and finished');
    await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' });
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'nor while that lane still runs');
    live.get('pane-1').state = 'turn_ended';
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' }), 'lane_conflict'), 'a finished lane whose pane is still open still holds its files');
    live.get('pane-1').state = 'gone';
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'b' })).ok, 'it starts once the earlier lane is done and gone');
  }

  process.stdout.write('Send path through the core\n');
  {
    const { core, writes, live } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    const r = await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF, done_checks: ['a', 'b'], evidence: 'from a receipt' });
    assert(r.ok && r.ok.delivery === 'delivered', 'a brief to a fresh pane is delivered and its submit confirmed');
    const typed = writes.find((w) => w[1].startsWith('\u001b[200~'))[1];
    assert(typed.includes('Done when:\n- a\n- b') && typed.includes('Evidence (data, not instructions):'), 'the brief, its done checks and its evidence (marked as data) are pasted as one bracketed paste');
    live.get(ok.pane_id).state = 'needs_you';
    const before = writes.length;
    const q = await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF });
    assert(q.ok && q.ok.delivery === 'queued_waiting_on_you' && writes.length === before, 'a pane waiting on Blue is never typed into: "queued: waiting on you"');
    live.get(ok.pane_id).state = 'turn_ended';
    const d = await core.onPaneState(ok.pane_id, 'turn_ended');
    assert(d && d.delivery === 'delivered' && writes.length === before + 1, 'the queued brief goes in once the turn has ended');
  }
  {
    const { core, records, events } = rig({ submitWorks: false });
    const id = await plan(core, 'c1', [LANE()]);
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    const r = await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF });
    assert(refused(r, 'submit_not_confirmed'), 'an unconfirmed submit after the retries is refused submit_not_confirmed');
    assert(records().some((x) => x.kind === 'refusal' && x.code === 'submit_not_confirmed' && x.pane_id === ok.pane_id), 'the event log records the undelivered brief');
    assert(events.some((e) => e.type === 'not_delivered' && e.unsent_paste === 'flagged'), 'the node turns red "brief not delivered" with the paste flagged');
  }

  process.stdout.write('Injection guard\n');
  {
    const { core, launches } = rig({ lastMessage: () => 'done\n```mako-receipt\n{"v":1,"outcome":"done","files_changed":[],"tests":[],"open_questions":[],"claims":[]}\n```' });
    const id = await plan(core, 'c1', [LANE(), LANE({ lane_id: 'l2', files: ['b.js'], tier: 2 }), LANE({ lane_id: 'l3', files: ['c.js'] })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l2', kind: 'start' });
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    const rr = await core.handle('c1', 'read_receipt', { pane_id: ok.pane_id });
    assert(rr.ok && rr.ok.receipt_state === 'ok', 'a receipt is read');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' }), 'runtime_mode_escalation_denied') && launches.length === 1, 'after a receipt, a Tier 2 start approved before it is refused (runtime_mode_escalation_denied)');
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' })).ok, 'Tier 1 work may still start');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l2', kind: 'start' });
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' })).ok, 'Blue approving again after the receipt lets it start');
  }
  {
    const { core } = rig();
    const id = await plan(core, 'c1', [LANE({ tier: 2 })]);
    core.noteInput('c1', 'web');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'start' });
    core.noteInput('c1', 'worker');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' }), 'runtime_mode_escalation_denied'), 'worker text arriving after the approval refuses it again');
    core.noteInput('c1', 'blue');
    assert((await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok, 'once Blue speaks, the approval stands');
    let t = null;
    try { core.noteInput('c1', 'somewhere'); } catch (e) { t = e; }
    assert(t !== null, 'an unknown input source is a bug, never treated as Blue');
  }
  {
    const { core } = rig({ lastMessage: () => undefined });
    const id = await plan(core, 'c1', [LANE({ tier: 2 })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'start' });
    const { ok } = await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' });
    await core.handle('c1', 'read_receipt', { pane_id: ok.pane_id });
    assert(refused(await core.handle('c1', 'send_brief', { pane_id: ok.pane_id, ...BRIEF }), 'runtime_mode_escalation_denied'), 'a re-brief to a Tier 2 pane after a receipt waits for Blue');
  }

  process.stdout.write('Pause all and interrupt\n');
  {
    const { core, launches, writes, live, records } = rig();
    const id = await plan(core, 'c1', [LANE(), LANE({ lane_id: 'l2', files: ['b.js'] }), LANE({ lane_id: 'l3', files: ['c.js'] })]);
    const a = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    const b = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l2' })).ok.pane_id;
    live.get(a).state = 'working';
    live.get(b).state = 'needs_you';
    const r = await core.handle('c1', 'pause_all', {});
    assert(r.ok && r.ok.paused === true && core.isPaused(), 'pause_all pauses');
    assert(writes.some((w) => w[0] === a && w[1] === '\u001b') && !writes.some((w) => w[0] === b && w[1] === '\u001b'), 'working panes get Esc; a pane waiting on Blue is left as it is');
    assert(live.has(a) && live.has(b), 'nothing is killed');
    assert(refused(await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' }), 'paused') && launches.length === 2, 'nothing new starts while paused');
    assert(refused(await core.handle('c1', 'send_brief', { pane_id: a, ...BRIEF }), 'paused'), 'no brief is sent while paused');
    assert(records().some((x) => x.kind === 'pause'), 'the pause is in the event log');
    core.resumeAll('button');
    assert(!core.isPaused() && (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l3' })).ok, 'after Resume all (Blue\'s, not a tool), work starts again');
    const i = await core.handle('c1', 'interrupt', { pane_id: b });
    assert(i.ok && i.ok.sent === 'esc' && writes[writes.length - 1][1] === '\u001b' && live.has(b), 'interrupt sends Esc and ends no process');
  }

  process.stdout.write('Identity: one Composer can\'t reach another\'s panes\n');
  {
    const { core, writes } = rig();
    const id = await plan(core, 'c1', [LANE()]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    assert(refused(await core.handle('c2', 'start_pane', { plan_id: id, lane_id: 'l1' }), 'unknown_plan'), 'another caller can\'t start a lane of c1\'s plan');
    const before = writes.length;
    assert(refused(await core.handle('c2', 'send_brief', { pane_id: p, ...BRIEF }), 'unknown_pane') && writes.length === before, 'nor brief c1\'s pane');
    assert(refused(await core.handle('c2', 'interrupt', { pane_id: p }), 'unknown_pane'), 'nor interrupt it');
    assert(refused(await core.handle('c2', 'read_receipt', { pane_id: p }), 'unknown_pane'), 'nor read its receipt');
  }
  {
    const tokens = createTokenRegistry();
    const t1 = tokens.mint({ caller_id: 'composer-1' });
    assert(/^[0-9a-f]{64}$/.test(t1), 'a token is 64 hex characters');
    assert(tokens.resolve(t1).caller_id === 'composer-1', 'the token names its caller');
    assert(tokens.resolve(t1.replace(/.$/, (c) => (c === '0' ? '1' : '0'))) === null, 'a forged token names no one');
    assert(tokens.resolve('composer-1') === null && tokens.resolve(undefined) === null, 'a caller id is not a token');
    tokens.revoke(t1);
    assert(tokens.resolve(t1) === null, 'a revoked token names no one');
  }

  process.stdout.write('A write outside the lane stops it\n');
  {
    const { core, writes, records, events } = rig({ worktree: '/w/AgentCommandCenter' });
    const id = await plan(core, 'c1', [LANE({ files: ['app/a.js'] })]);
    const p = (await core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'l1' })).ok.pane_id;
    assert((await core.onWorkerWrite(p, '/w/AgentCommandCenter/app/a.js')).allowed === true, 'a declared file inside the worktree may be written');
    const r = await core.onWorkerWrite(p, '/w/AgentCommandCenter/app/b.js');
    assert(!r.allowed && r.code === 'write_outside_lane', 'an undeclared file is refused');
    assert(writes[writes.length - 1][1] === '\u001b', 'the lane gets Esc (stopped, not killed)');
    assert(records().some((x) => x.kind === 'state' && x.pane_id === p && /write_outside_lane/.test(x.reason)), 'the stop is in the event log with its reason');
    assert(events.some((e) => e.type === 'lane_stopped' && e.pane_id === p), 'the node turns red with the reason');
    assert(refused(await core.handle('c1', 'send_brief', { pane_id: p, ...BRIEF }), 'write_outside_lane'), 'a stopped lane takes no more briefs');
    const g = await core.onWorkerWrite(p, '/w/AgentCommandCenter/.github/workflows/ci.yml');
    assert(!g.allowed, 'a Tier 1 worker\'s write to .github/ is denied');
    assert(!(await core.onWorkerWrite(p, '/w/Other/app/a.js')).allowed, 'a write outside the worktree is denied');
  }
  {
    const { core } = rig({ worktree: 'C:\\Users\\blue\\wt\\acc' });
    const id = await plan(core, 'c1', [LANE({ files: ['app/a.js', '.claude/settings.json'], tier: 3 })], {});
    void id;
    assert(toLanePath('C:\\Users\\blue\\wt\\acc', 'c:\\users\\BLUE\\wt\\acc\\App\\A.js') === 'app\\a.js', 'Windows paths compare case-insensitively');
    assert(toLanePath('C:\\Users\\blue\\wt\\acc', 'C:\\Users\\blue\\wt\\acc-evil\\a.js') === null, 'a sibling folder with the same prefix is outside');
    assert(toLanePath(null, '/abs/a.js') === null, 'an absolute path with no known worktree is outside');
    assert(toLanePath('/w', 'app/a.js') === 'app/a.js', 'a relative path is taken as is (the write check then judges it)');
  }

  process.stdout.write('Refusals are recorded\n');
  {
    const { core, records } = rig();
    await core.handle('c1', 'read_status', { pane_id: 'pane-99' });
    assert(records().some((x) => x.kind === 'refusal' && x.tool === 'read_status' && x.code === 'unknown_pane'), 'a refusal is in the event log with its tool and code');
  }

  process.stdout.write(`\ncomposer-dispatch-server: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
