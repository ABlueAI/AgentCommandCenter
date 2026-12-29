'use strict';
// Run: node app/composer/recovery.test.js
//
// S76: restart recovery (app/composer/recovery.js; docs/COMPOSER-V1.md "V5", "V10").
//   - Killing Mako mid-run and restarting it shows every task with its true state (the V12 pass bar,
//     as an automated test): a child process writes a run to the event log and is killed with
//     SIGKILL mid-append; a fresh read-back in this process gives the card.
//   - A Tier 2 restart asks for "start" again, a Tier 3 restart for the safe phrase again (refused
//     while S79's phrase check doesn't exist), and a Tier 1 restart goes on Blue's click.
//   - A fenced role is never resumed, by Restart or by Resume all.
//   - Resume all after Pause all restarts only Tier 1 tasks by itself; nothing restarts while paused.
//   - A torn, corrupt or unreadable log is named on the card, never shown as "nothing was running",
//     and the other tasks' true states still show.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createEventLog, LOG_FILE } = require('./event-log');
const r = require('./recovery');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const FENCED = new Set(['web-scout', 'operator', 'source-scout', 'page-reader']);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-recovery-'));

function killMidRun(dir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'recovery-kill-child.js'), dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the child never got ready')); }, 15000);
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => {
      out += d;
      // Let it append for a moment so the kill lands mid-stream, then kill it the hard way.
      if (out.includes('ready')) setTimeout(() => child.kill('SIGKILL'), 150);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      // On Windows, kill() is TerminateProcess and the exit shows as code 1 with no signal. The
      // child's own failure exits (2, 3) print a reason on stderr, so either one is a failure here.
      const killed = signal === 'SIGKILL' || (process.platform === 'win32' && code === 1);
      if (killed && err === '' && out.includes('ready')) resolve();
      else reject(new Error(`the child was not killed mid-run as planned (code ${code}, signal ${signal}): ${err}`));
    });
  });
}

async function main() {
  process.stdout.write('Killed mid-run, then restarted\n');
  const dir = path.join(tmpRoot, 'killed');
  await killMidRun(dir);
  const seen = [];
  const rb = createEventLog({ dir, onProblem: (p) => seen.push(p) }).readBack();
  assert(rb.state === 'ok' && rb.records.length > 11, `the log survives the kill (${rb.records.length} records read back)`);
  assert(rb.problems.every((p) => p.kind === 'torn_last_record') && rb.problems.length <= 1,
    'the only possible damage is one torn last record, and it is named if present');
  // Right after Mako restarts, no pane runs.
  const card = r.recoveryCard(rb, new Map(), { fencedRoles: FENCED, phraseCheck: false });
  const row = (task, lane) => card.tasks.find((t) => t.task_id === task && t.lane_id === lane);
  assert(card.show === true, 'the "this was running when Mako stopped" card shows');
  assert(card.tasks.length === 5, '[T19] every task still running at the kill is on the card, and only those');
  assert(!row('task-done', 'lane-1'), 'a task whose turn had ended is not on the card');
  assert(row('task-build', 'lane-1').true_state === 'pane_gone', 'a working task whose pane died is "pane gone"');
  assert(row('task-build', 'lane-2').true_state === 'pane_gone' && row('task-build', 'lane-2').last_state === 'needs_you',
    'a task that waited on Blue is "pane gone", with its last state kept');
  assert(row('task-new', 'lane-1').true_state === 'not_started', 'an intent with no pane is "not started"');
  assert(card.tasks.every((t) => t.actions.join() === 'restart,drop'), 'each task offers Restart and Drop');
  assert(row('task-build', 'lane-1').restart.ready && row('task-build', 'lane-1').restart.action === 'resume', 'Tier 1: Restart resumes its session on Blue\'s click');
  assert(row('task-new', 'lane-1').restart.ready && row('task-new', 'lane-1').restart.action === 'start' && row('task-new', 'lane-1').session_id,
    'a start killed before its launch starts fresh with the session id minted in its intent (Claude Code never created it)');
  assert(!row('task-build', 'lane-2').restart.ready && row('task-build', 'lane-2').restart.code === 'tier_needs_start', 'Tier 2: Restart asks for "start" again');
  assert(!row('task-ci', 'lane-1').restart.ready && row('task-ci', 'lane-1').restart.code === 'phrase_check_unavailable',
    'Tier 3: Restart is refused while the safe-phrase check does not exist');
  assert(row('task-scout', 'lane-1').fenced && !row('task-scout', 'lane-1').restart.ready, 'a fenced role cannot be restarted');

  process.stdout.write('\nThe same run with live panes\n');
  const live = new Map([
    ['pane-1', { state: 'working' }],
    ['pane-2', { state: 'needs_you' }],
    ['pane-3', { state: 'gone' }],
  ]);
  const card2 = r.recoveryCard(rb, live, { fencedRoles: FENCED });
  const row2 = (task, lane) => card2.tasks.find((t) => t.task_id === task && t.lane_id === lane);
  assert(row2('task-build', 'lane-1').true_state === 'resumed', 'a running pane is "resumed"');
  assert(row2('task-build', 'lane-2').true_state === 'waiting_on_you', 'a running pane that waits on Blue is "waiting on you"');
  assert(row2('task-ci', 'lane-1').true_state === 'pane_gone', 'a pane reported gone is "pane gone"');
  assert(!row2('task-build', 'lane-1').restart.ready, '[T19] a running pane is not restarted');

  process.stdout.write('\nRestart decisions\n');
  const t = (tier, extra) => ({ task_id: 'x', lane_id: 'y', tier, session_id: '00000000-0000-4000-8000-000000000001', ...(extra || {}) });
  assert(r.restartDecision(t(1), {}).ok, 'Tier 1 restarts');
  assert(r.restartDecision(t(1, { session_id: null }), {}).action === 'start', 'a task with no session starts fresh');
  assert(r.restartDecision(t(2), { approval: 'start' }).ok, 'Tier 2 restarts after "start"');
  assert(r.restartDecision(t(2), { approval: 'phrase' }).code === 'tier_needs_start', 'Tier 2 needs "start", not some other approval');
  assert(r.restartDecision(t(3), { approval: 'start', phraseCheck: true }).code === 'tier_needs_phrase', 'Tier 3 is not restarted by "start"');
  assert(r.restartDecision(t(3), { approval: 'phrase', phraseCheck: false }).code === 'phrase_check_unavailable', 'Tier 3 is refused without a working phrase check, even with a phrase approval');
  assert(r.restartDecision(t(3), { approval: 'phrase', phraseCheck: true }).ok, 'Tier 3 restarts after the safe phrase');
  assert(r.restartDecision(t(1), { paused: true }).code === 'paused', 'nothing restarts while Pause all is on');
  for (const role of FENCED) {
    const d = r.restartDecision(t(1, { role }), { fencedRoles: FENCED, approval: 'phrase', phraseCheck: true });
    assert(!d.ok && d.code === 'launcher_guard_denied' && /never resumed/.test(d.reason), `fenced role ${role} is never restarted, whatever the approval`);
  }
  assert(r.restartDecision(t(undefined), {}).code === 'launcher_guard_denied', 'a task with no tier on record is refused');
  assert(r.restartDecision(t(2), { approval: 'start', auto: true }).code === 'tier_needs_start', 'Resume all never restarts Tier 2 by itself');

  process.stdout.write('\nPause all and Resume all (V10)\n');
  const rec = (o, seq) => ({ v: 1, seq, at: `2026-12-07T01:00:${String(seq).padStart(2, '0')}Z`, ...o });
  const base = { provider: 'claude', model: 'opus-5.6', effort: 'high', repo: 'AgentCommandCenter' };
  const records = [
    rec({ kind: 'intent', action: 'start', task_id: 'a', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000001', ...base }, 1),
    rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p1', to: 'working' }, 2),
    rec({ kind: 'intent', action: 'start', task_id: 'b', lane_id: 'l1', tier: 2, session_id: '00000000-0000-4000-8000-000000000002', ...base }, 3),
    rec({ kind: 'state', task_id: 'b', lane_id: 'l1', pane_id: 'p2', to: 'working' }, 4),
    rec({ kind: 'intent', action: 'start', task_id: 'c', lane_id: 'l1', tier: 1, role: 'operator', session_id: '00000000-0000-4000-8000-000000000003', ...base }, 5),
    rec({ kind: 'state', task_id: 'c', lane_id: 'l1', pane_id: 'p3', to: 'working' }, 6),
    rec({ kind: 'intent', action: 'start', task_id: 'd', lane_id: 'l1', tier: 3, session_id: '00000000-0000-4000-8000-000000000004', ...base }, 7),
    rec({ kind: 'state', task_id: 'd', lane_id: 'l1', pane_id: 'p4', to: 'working' }, 8),
    rec({ kind: 'pause', by: 'button' }, 9),
  ];
  const pausedCard = r.recoveryCard({ state: 'ok', records, problems: [] }, new Map(), { fencedRoles: FENCED });
  assert(pausedCard.paused && pausedCard.paused.since === '2026-12-07T01:00:09Z', 'the card says Pause all is on, and since when');
  assert(pausedCard.tasks.every((x) => !x.restart.ready && (x.restart.code === 'paused' || x.fenced)), 'while paused, no task is ready to restart');
  const plan = r.resumeAllPlan(pausedCard, { fencedRoles: FENCED, phraseCheck: true });
  assert(plan.restart.map((x) => x.task_id).join() === 'a', 'Resume all restarts the Tier 1 task by itself');
  assert(plan.restart[0].action === 'resume', 'and resumes its session rather than starting it fresh');
  assert(plan.waiting.map((x) => `${x.row.task_id}:${x.code}`).join() === 'b:tier_needs_start,d:tier_needs_phrase', 'Tier 2 and 3 wait for "start" and the phrase');
  assert(plan.never.map((x) => x.task_id).join() === 'c', 'the fenced role is never resumed by Resume all');
  const resumed = r.recoveryCard({ state: 'ok', records: [...records, rec({ kind: 'resume', by: 'phrase' }, 10)], problems: [] }, new Map(), { fencedRoles: FENCED });
  assert(resumed.paused === null && resumed.tasks.find((x) => x.task_id === 'a').restart.ready, 'after a resume record, Tier 1 is ready again');

  process.stdout.write('\nDrop, resume chains and the fold\n');
  const drop = r.dropEvent({ task_id: 'a', lane_id: 'l1' });
  assert(drop && drop.kind === 'drop' && drop.by === 'blue', 'Drop writes a drop record for the task');
  assert(r.dropEvent({ task_id: 'a' }) === null && r.dropEvent(null) === null, 'Drop of an incomplete row writes nothing');
  const dropped = r.recoveryCard({ state: 'ok', records: [...records.slice(0, 2), rec({ ...drop }, 3)], problems: [] }, new Map(), {});
  assert(dropped.tasks.length === 0 && dropped.show === false, 'a dropped task leaves the card');
  const chain = [
    ...records.slice(0, 2),
    rec({ kind: 'state', task_id: 'a', pane_id: 'p1', to: 'gone' }, 3),
    rec({ kind: 'intent', action: 'resume', task_id: 'a', lane_id: 'l1', pane_id: 'p1', tier: 1, session_id: '00000000-0000-4000-8000-000000000001', ...base }, 4),
    rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p9', to: 'working' }, 5),
    rec({ kind: 'state', task_id: 'a', pane_id: 'p1', to: 'gone' }, 6), // a late record from the old pane
  ];
  {
    // A pane recorded gone mid-work keeps its task on the card (V5: "its pane ... restarts mid-work").
    const head = records.slice(0, 2);
    const goneMidWork = r.recoveryCard({ state: 'ok', records: [...head, rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p1', to: 'gone' }, 3)], problems: [] }, new Map(), {});
    const gRow = goneMidWork.tasks.find((x) => x.task_id === 'a');
    assert(goneMidWork.show === true && gRow && gRow.true_state === 'pane_gone' && gRow.restart.ready === true && gRow.restart.action === 'resume',
      'a task whose pane was recorded gone mid-work stays on the card as pane_gone, ready to resume');
    const goneAfterEnd = r.recoveryCard({ state: 'ok', records: [...head,
      rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p1', to: 'turn_ended' }, 3),
      rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p1', to: 'gone' }, 4)], problems: [] }, new Map(), {});
    assert(goneAfterEnd.tasks.length === 0 && goneAfterEnd.show === false, 'a pane gone after its turn ended is not on the card');
    const goneTwice = r.recoveryCard({ state: 'ok', records: [...head,
      rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p1', to: 'gone' }, 3),
      rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p1', to: 'gone' }, 4)], problems: [] }, new Map(), {});
    assert(goneTwice.tasks.length === 1, 'a repeated gone record keeps the task unfinished');
    const goneDropped = r.recoveryCard({ state: 'ok', records: [...head,
      rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p1', to: 'gone' }, 3), rec({ ...drop }, 4)], problems: [] }, new Map(), {});
    assert(goneDropped.tasks.length === 0, 'Drop removes a task whose pane was gone mid-work');
  }
  const { tasks } = r.foldTasks(chain);
  const ta = [...tasks.values()][0];
  assert(ta.pane_id === 'p9' && ta.last_state === 'working' && ta.resumed_from === 'p1', 'a resume moves the task to its new pane, and the old pane no longer speaks for it');
  const lateGone = r.foldTasks([
    ...records.slice(0, 2),
    rec({ kind: 'intent', action: 'resume', task_id: 'a', lane_id: 'l1', pane_id: 'p1', tier: 1, session_id: '00000000-0000-4000-8000-000000000001', ...base }, 3),
    rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p1', to: 'gone' }, 4), // the old pane's late record
    rec({ kind: 'state', task_id: 'a', lane_id: 'l1', pane_id: 'p9', to: 'working' }, 5),
  ]);
  const tl = [...lateGone.tasks.values()][0];
  assert(tl.pane_id === 'p9' && tl.last_state === 'working', 'an old pane\'s late "gone" after a resume intent is not taken as the new pane');
  const restartedAfterDrop = r.foldTasks([...records.slice(0, 2), rec({ ...drop }, 3),
    rec({ kind: 'intent', action: 'resume', task_id: 'a', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000001', ...base }, 4)]);
  assert(r.wasRunning([...restartedAfterDrop.tasks.values()][0]), 'a new intent after a Drop puts the task back');

  process.stdout.write('\nA new pane binds only to its own lane\n');
  {
    const cx = { provider: 'codex', model: 'gpt-5.5', effort: 'high', repo: 'AgentCommandCenter' };
    const recs = [
      rec({ kind: 'intent', action: 'start', task_id: 'x', lane_id: 'l1', tier: 1, ...cx }, 1),
      rec({ kind: 'refusal', tool: 'start_pane', code: 'launcher_guard_denied', message: 'refused' }, 2),
      rec({ kind: 'intent', action: 'start', task_id: 'x', lane_id: 'l2', tier: 1, role: 'web-scout', ...cx }, 3),
      rec({ kind: 'state', task_id: 'x', lane_id: 'l2', pane_id: 'p2', to: 'working', session_id: '00000000-0000-4000-8000-000000000042' }, 4),
      rec({ kind: 'state', task_id: 'x', pane_id: 'p7', to: 'working', session_id: '00000000-0000-4000-8000-000000000043' }, 5),
    ];
    const f = r.foldTasks(recs).tasks;
    const l1 = [...f.values()].find((x) => x.lane_id === 'l1');
    const l2 = [...f.values()].find((x) => x.lane_id === 'l2');
    assert(l1.pane_id === null && l1.session_id === null, 'a refused lane keeps no pane and no session from a neighbour lane');
    assert(l2.pane_id === 'p2' && l2.session_id === '00000000-0000-4000-8000-000000000042' && l2.role === 'web-scout', 'the fenced lane keeps its own pane, session and role');
    const c = r.recoveryCard({ state: 'ok', records: recs, problems: [] }, new Map(), { fencedRoles: FENCED });
    const plan = r.resumeAllPlan(c, { fencedRoles: FENCED });
    assert(plan.restart.every((x) => x.lane_id !== 'l2') && plan.never.some((x) => x.lane_id === 'l2'), 'Resume all never restarts the fenced lane under its neighbour\'s name');
    assert(c.tasks.find((x) => x.lane_id === 'l1').restart.action === 'start', 'the refused lane restarts fresh, never with another lane\'s session');
  }

  process.stdout.write('\nPane ids reused across Mako runs, and launches that answer out of order\n');
  {
    const cl = { provider: 'claude', model: 'opus-5.6', effort: 'high', repo: 'AgentCommandCenter' };
    const recs = [
      // run 1: task X on pty1, finished
      rec({ kind: 'intent', action: 'start', task_id: 'x', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000001', ...cl }, 1),
      rec({ kind: 'state', task_id: 'x', lane_id: 'l1', pane_id: 'pty1', to: 'turn_ended' }, 2),
      // run 2: pane ids start again; task Y gets pty1
      rec({ kind: 'intent', action: 'start', task_id: 'y', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000002', ...cl }, 3),
      rec({ kind: 'state', task_id: 'y', lane_id: 'l1', pane_id: 'pty1', to: 'working' }, 4),
      // two lanes of task Z whose launches answer out of order
      rec({ kind: 'intent', action: 'start', task_id: 'z', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000003', ...cl }, 5),
      rec({ kind: 'intent', action: 'start', task_id: 'z', lane_id: 'l2', tier: 3, session_id: '00000000-0000-4000-8000-000000000004', ...cl }, 6),
      rec({ kind: 'state', task_id: 'z', lane_id: 'l2', pane_id: 'pty3', to: 'working' }, 7),
      rec({ kind: 'state', task_id: 'z', lane_id: 'l1', pane_id: 'pty2', to: 'working' }, 8),
    ];
    const f = r.foldTasks(recs).tasks;
    const get = (task, lane) => f.get(`${task}\u0000${lane}`);
    assert(get('x', 'l1').last_state === 'turn_ended' && get('y', 'l1').pane_id === 'pty1' && get('y', 'l1').last_state === 'working',
      'a reused pane id binds to the new task; the finished task stays finished');
    assert(get('z', 'l1').pane_id === 'pty2' && get('z', 'l2').pane_id === 'pty3', 'each lane keeps its own pane when launches answer out of order');
    const card = r.recoveryCard({ state: 'ok', records: recs, problems: [] }, new Map(), { fencedRoles: FENCED });
    assert(!card.tasks.some((t) => t.task_id === 'x'), 'the finished task is not offered for Restart');
    assert(card.tasks.find((t) => t.task_id === 'z' && t.lane_id === 'l2').restart.code === 'phrase_check_unavailable', 'the Tier 3 lane keeps its own tier');

    // Codex's finding on 226615c: an old task still working when Mako stopped, whose pane id a new
    // task of the next run took, must not read as resumed from the new task's live pane.
    const owned = [
      // run 1: task P on pty1, still working when Mako stopped
      rec({ kind: 'intent', action: 'start', task_id: 'p', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000005', ...cl }, 1),
      rec({ kind: 'state', task_id: 'p', lane_id: 'l1', pane_id: 'pty1', to: 'working' }, 2),
      // run 2: task Q gets pty1, and is working now
      rec({ kind: 'intent', action: 'start', task_id: 'q', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000006', ...cl }, 3),
      rec({ kind: 'state', task_id: 'q', lane_id: 'l1', pane_id: 'pty1', to: 'working' }, 4),
    ];
    const live = new Map([['pty1', { pane_id: 'pty1', state: 'working' }]]);
    const ownedCard = r.recoveryCard({ state: 'ok', records: owned, problems: [] }, live, { fencedRoles: FENCED });
    const oldRow = ownedCard.tasks.find((t) => t.task_id === 'p');
    const newRow = ownedCard.tasks.find((t) => t.task_id === 'q');
    assert(oldRow && oldRow.true_state === 'pane_gone' && oldRow.restart.ready === true && oldRow.restart.action === 'resume',
      'an old task whose pane id a newer task took reads as pane_gone and can be restarted from its own session');
    assert(newRow && newRow.true_state === 'resumed', 'the newer task owns the reused pane id and reads as running');
    const ownedPlan = r.resumeAllPlan(ownedCard, { fencedRoles: FENCED });
    assert(ownedPlan.restart.some((x) => x.task_id === 'p') && !ownedPlan.restart.some((x) => x.task_id === 'q'),
      'Resume all restarts the old task and leaves the newer, running one alone');
  }

  process.stdout.write('\nA stale pane binding never marks a resumed task lost (issue #618)\n');
  {
    const cl = { provider: 'claude', model: 'opus-5.6', effort: 'high', repo: 'AgentCommandCenter' };
    const sid = '00000000-0000-4000-8000-000000000007';
    const recs = [
      // run 1: task R on pty1, then resumed onto pty9 by an intent that names no pane (before #629 byPane kept mapping pty1 to R)
      rec({ kind: 'intent', action: 'start', task_id: 'r', lane_id: 'l1', tier: 1, session_id: sid, ...cl }, 1),
      rec({ kind: 'state', task_id: 'r', lane_id: 'l1', pane_id: 'pty1', to: 'working' }, 2),
      rec({ kind: 'intent', action: 'resume', task_id: 'r', lane_id: 'l1', tier: 1, session_id: sid, ...cl }, 3), // no pane_id: the old binding is dropped at this intent (#629)
      rec({ kind: 'state', task_id: 'r', lane_id: 'l1', pane_id: 'pty9', to: 'working' }, 4),
      // run 2: pane ids start again and task S takes pty1, recorded after R's own state
      rec({ kind: 'intent', action: 'start', task_id: 's', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000008', ...cl }, 5),
      rec({ kind: 'state', task_id: 's', lane_id: 'l1', pane_id: 'pty1', to: 'working' }, 6),
    ];
    const f = r.foldTasks(recs).tasks;
    const tr = f.get('r\u0000l1');
    const ts = f.get('s\u0000l1');
    assert(tr.pane_id === 'pty9' && tr.pane_lost === false, 'a resumed task whose old pane id a newer task took is not marked lost');
    assert(ts.pane_id === 'pty1' && ts.pane_lost === false, 'the newer task owns the reused pane id');
    // What Blue sees: with both panes live, the resumed task reads as running and Resume all leaves it alone.
    const live = new Map([['pty9', { pane_id: 'pty9', state: 'working' }], ['pty1', { pane_id: 'pty1', state: 'working' }]]);
    const card = r.recoveryCard({ state: 'ok', records: recs, problems: [] }, live, { fencedRoles: FENCED });
    const rowR = card.tasks.find((t) => t.task_id === 'r');
    assert(rowR && rowR.true_state === 'resumed', 'on the card the resumed task reads as running on its new pane, not pane_gone');
    assert(!r.resumeAllPlan(card, { fencedRoles: FENCED }).restart.some((x) => x.task_id === 'r'), 'Resume all leaves the running resumed task alone');
    // Issue #629: a task that moved to a new pane gives up its old pane id, so a late receipt or a state
    // with no lane for that id (an older writer) no longer reaches it.
    const moved = [...recs.slice(0, 4),
      rec({ kind: 'receipt', pane_id: 'pty1', receipt_state: 'unreadable', reason: 'late record for the old pane' }, 5),
      rec({ kind: 'state', task_id: 'r', pane_id: 'pty1', to: 'gone' }, 6)];
    const mr = r.foldTasks(moved).tasks.get('r\u0000l1');
    assert(mr.receipt_state === undefined, 'a receipt for the old pane id is not applied to the task that moved away');
    assert(mr.pane_id === 'pty9' && mr.last_state === 'working', 'and a lane-less state for the old pane id does not move it back or change its state');
    const fresh = r.foldTasks(recs.slice(0, 4).concat(rec({ kind: 'receipt', pane_id: 'pty9', receipt_state: 'none' }, 5))).tasks.get('r\u0000l1');
    assert(fresh.receipt_state === 'none', 'a receipt for the pane it now holds still reaches it');
    // The window between a resume intent that names no pane and the task's first state on its new pane:
    // a late record for the old pane id must not bind the task back, nor drop its real new pane.
    const gap = [...recs.slice(0, 3),
      rec({ kind: 'state', task_id: 'r', pane_id: 'pty1', to: 'gone' }, 4), // late, no lane
      rec({ kind: 'receipt', pane_id: 'pty1', receipt_state: 'unreadable', reason: 'late record for the old pane' }, 5),
      rec({ kind: 'state', task_id: 'r', lane_id: 'l1', pane_id: 'pty9', to: 'working' }, 6)];
    const gr = r.foldTasks(gap).tasks.get('r\u0000l1');
    assert(gr.pane_id === 'pty9' && gr.last_state === 'working' && gr.receipt_state === undefined && gr.gone_unfinished === false,
      'a late record for the old pane id, before the new pane\'s first state, neither binds the task back nor drops its new pane');
    // The same window with a newer task taking the old pane id before the resumed task's new pane reports.
    const take = [...recs.slice(0, 3), ...recs.slice(4, 6), recs[3]].map((x, i) => ({ ...x, seq: i + 1, at: `2026-12-07T01:00:${String(i + 1).padStart(2, '0')}Z` }));
    const tk = r.foldTasks(take).tasks;
    assert(tk.get('r\u0000l1').pane_id === 'pty9' && tk.get('r\u0000l1').pane_lost === false && tk.get('s\u0000l1').pane_id === 'pty1',
      'a newer task taking the old pane id before the resumed task\'s new pane reports does not mark it lost');
    // A task that really still holds the id does lose it when a newer task takes it (the earlier case).
    const held = r.foldTasks(recs.filter((x) => x.seq !== 3 && x.seq !== 4)).tasks;
    assert(held.get('r\u0000l1').pane_lost === true && held.get('r\u0000l1').pane_id === 'pty1',
      'a task that still holds the pane id is still marked lost when a newer task takes it');
  }

  process.stdout.write('\nA damaged log is named on the card\n');
  const dmg = path.join(tmpRoot, 'damaged');
  fs.mkdirSync(dmg, { recursive: true });
  fs.writeFileSync(path.join(dmg, LOG_FILE), records.slice(0, 2).map((x) => JSON.stringify(x)).join('\n') + '\n{not json\n'
    + JSON.stringify(records[2]) + '\n' + JSON.stringify(records[3]) + '\n{"v":1,"seq":5,"at":"2026');
  const dmgCard = r.recoveryCard(createEventLog({ dir: dmg }).readBack(), new Map(), { fencedRoles: FENCED });
  assert(dmgCard.show && dmgCard.log.problems.map((p) => p.kind).join() === 'corrupt_record,torn_last_record',
    'a corrupt line and a torn last line are both named on the card');
  assert(dmgCard.tasks.map((x) => x.task_id).join() === 'a,b', 'the other tasks still show with their true states');
  const empty = r.recoveryCard({ state: 'ok', records: [], problems: [{ kind: 'corrupt_record', line: 1, reason: 'not JSON' }] }, new Map(), {});
  assert(empty.show === true, 'a log whose only content is a bad line still shows the card, never "nothing was running"');
  const unreadable = r.recoveryCard({ state: 'unreadable', reason: 'the event log could not be read (EACCES: denied)', records: [], problems: [{ kind: 'unreadable', reason: 'x' }] }, new Map(), {});
  assert(unreadable.show && unreadable.log.state === 'unreadable' && /EACCES/.test(unreadable.log.reason), 'an unreadable log shows the card with its reason');
  assert(r.recoveryCard(undefined, new Map(), {}).log.state === 'unreadable', 'no read-back at all is shown as unreadable, not as an empty log');
  assert(r.recoveryCard({ state: 'ok', records: [], problems: [] }, new Map(), {}).show === false, 'a clean, empty log shows no card');

  finish();
}

// The one summary line, reached from the normal end and from a crash alike.
function finish() {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* a leftover temp folder is harmless */ }
  process.stdout.write(`\ncomposer-recovery: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  process.stderr.write(`  x FAIL: ${e && e.stack ? e.stack : e}\n`);
  failed++;
  finish();
});
