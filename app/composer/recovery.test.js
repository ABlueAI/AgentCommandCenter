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
      if (signal === 'SIGKILL' || (process.platform === 'win32' && code !== 0 && out.includes('ready'))) resolve();
      else reject(new Error(`the child exited on its own (code ${code}, signal ${signal}): ${err}`));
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
  assert(card.tasks.length === 5, 'every task still running at the kill is on the card, and only those');
  assert(!row('task-done', 'lane-1'), 'a task whose turn had ended is not on the card');
  assert(row('task-build', 'lane-1').true_state === 'pane_gone', 'a working task whose pane died is "pane gone"');
  assert(row('task-build', 'lane-2').true_state === 'pane_gone' && row('task-build', 'lane-2').last_state === 'needs_you',
    'a task that waited on Blue is "pane gone", with its last state kept');
  assert(row('task-new', 'lane-1').true_state === 'not_started', 'an intent with no pane is "not started"');
  assert(card.tasks.every((t) => t.actions.join() === 'restart,drop'), 'each task offers Restart and Drop');
  assert(row('task-build', 'lane-1').restart.ready && row('task-build', 'lane-1').restart.action === 'resume', 'Tier 1: Restart resumes its session on Blue\'s click');
  assert(row('task-new', 'lane-1').restart.ready && row('task-new', 'lane-1').restart.action === 'resume',
    'a start killed before its launch still resumes the session minted in its intent');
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
  assert(!row2('task-build', 'lane-1').restart.ready, 'a running pane is not restarted');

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
  const base = { provider: 'claude', model: 'opus-5.5', effort: 'high', repo: 'AgentCommandCenter' };
  const records = [
    rec({ kind: 'intent', action: 'start', task_id: 'a', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000001', ...base }, 1),
    rec({ kind: 'state', task_id: 'a', pane_id: 'p1', to: 'working' }, 2),
    rec({ kind: 'intent', action: 'start', task_id: 'b', lane_id: 'l1', tier: 2, session_id: '00000000-0000-4000-8000-000000000002', ...base }, 3),
    rec({ kind: 'state', task_id: 'b', pane_id: 'p2', to: 'working' }, 4),
    rec({ kind: 'intent', action: 'start', task_id: 'c', lane_id: 'l1', tier: 1, role: 'operator', session_id: '00000000-0000-4000-8000-000000000003', ...base }, 5),
    rec({ kind: 'state', task_id: 'c', pane_id: 'p3', to: 'working' }, 6),
    rec({ kind: 'intent', action: 'start', task_id: 'd', lane_id: 'l1', tier: 3, session_id: '00000000-0000-4000-8000-000000000004', ...base }, 7),
    rec({ kind: 'state', task_id: 'd', pane_id: 'p4', to: 'working' }, 8),
    rec({ kind: 'pause', by: 'button' }, 9),
  ];
  const pausedCard = r.recoveryCard({ state: 'ok', records, problems: [] }, new Map(), { fencedRoles: FENCED });
  assert(pausedCard.paused && pausedCard.paused.since === '2026-12-07T01:00:09Z', 'the card says Pause all is on, and since when');
  assert(pausedCard.tasks.every((x) => !x.restart.ready && (x.restart.code === 'paused' || x.fenced)), 'while paused, no task is ready to restart');
  const plan = r.resumeAllPlan(pausedCard, { fencedRoles: FENCED, phraseCheck: true });
  assert(plan.restart.map((x) => x.task_id).join() === 'a', 'Resume all restarts the Tier 1 task by itself');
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
    rec({ kind: 'state', task_id: 'a', pane_id: 'p9', to: 'working' }, 5),
    rec({ kind: 'state', task_id: 'a', pane_id: 'p1', to: 'gone' }, 6), // a late record from the old pane
  ];
  const { tasks } = r.foldTasks(chain);
  const ta = [...tasks.values()][0];
  assert(ta.pane_id === 'p9' && ta.last_state === 'working' && ta.resumed_from === 'p1', 'a resume moves the task to its new pane, and the old pane no longer speaks for it');
  const restartedAfterDrop = r.foldTasks([...records.slice(0, 2), rec({ ...drop }, 3),
    rec({ kind: 'intent', action: 'resume', task_id: 'a', lane_id: 'l1', tier: 1, session_id: '00000000-0000-4000-8000-000000000001', ...base }, 4)]);
  assert(r.wasRunning([...restartedAfterDrop.tasks.values()][0]), 'a new intent after a Drop puts the task back');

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

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  process.stdout.write(`\ncomposer-recovery: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  process.stderr.write(`  x FAIL: ${e && e.stack ? e.stack : e}\n`);
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* reported below */ }
  process.stdout.write(`\ncomposer-recovery: ${passed} passed, ${failed + 1} failed\n`);
  process.exit(1);
});
