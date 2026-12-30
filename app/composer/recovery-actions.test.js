'use strict';
// Run: node app/composer/recovery-actions.test.js
//
// S80 (docs/COMPOSER-V1.md "V5", "V10"): Restart, Drop and Resume all on the "this was running when
// Mako stopped" card. Two Mako runs share one real event log: the first starts lanes and is dropped
// (as a crash drops it), the second reads the log back with the real start-up code and acts on the
// card through the real dispatch core, adapter, guard and send path. Only the panes are stand-ins.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createComposerCore } = require('./composer-core');
const { composerStartup, COMPOSER_DIR } = require('./startup');
const { createRecoveryActions } = require('./recovery-actions');
const { createDispatchCore } = require('./dispatch-server');
const { createLlmGuard } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const buildMode = require('../build-mode');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; process.stdout.write(`  ✓ ${name}\n`); } catch (e) { failed++; console.error(`  x FAIL: ${name}`); console.error(e); }
}

const FENCED = new Set(['web-scout']);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-recovery-actions-'));
let cases = 0;
let sids = 0;

const detector = { status: () => ({ state: 'ready', reason: null }), async reload() {}, async load() {},
  async classify(inputs) { return inputs.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0.001, tier2Available: true, tier2SkipReason: null, coverageDegraded: false })); } };

// One run of Mako on `dir`: start-up reads the log, the core is built on what it read.
function mako(dir, o = {}) {
  const st = composerStartup({ userDataDir: dir, leaseOk: true, fencedRoles: FENCED });
  assert.equal(st.readBack.state, 'ok');
  assert.deepEqual(st.readBack.problems, []);
  const live = new Map();
  const m = { st, live, launches: [], events: [], lines: [], writes: [], mode: 'full_tilt', rail: ['AgentCommandCenter'], phrase: false, usedPhrase: 0, launchAnswer: null, message: undefined, caller: 'composer-1' };
  let panes = 0;
  let ids = 0;
  let clock = Date.parse('2026-12-28T08:00:00Z');
  const built = createComposerCore({
    log: st.log, records: st.readBack.records, guard: createLlmGuard({ detector, masker: createSecretMasker() }), notify() {},
    launch: async (req) => {
      m.launches.push(req);
      if (m.launchAnswer) return m.launchAnswer(req);
      const id = `pty-${++panes}`; // pane ids start again at each run, as in the app
      live.set(id, { pane_id: id, state: 'starting', since: '2026-12-28T07:59:00Z', model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id, session_id: req.session_id };
    },
    write: (id, data) => { m.writes.push([id, data]); const p = live.get(id); if (!p) return { ok: false, reason: 'pty-missing' }; if (data.startsWith('\u001b[200~')) p.state = 'working'; return { ok: true }; },
    status: (id) => live.get(id) || null,
    lastMessage: () => m.message,
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`,
    fencedRoles: FENCED, repos: () => m.rail,
    buildMode: () => buildMode.effectiveMode({ mode: m.mode, ends: '2099-12-31' }, new Date(clock)),
    worktreeOf: () => '/w/AgentCommandCenter',
    sleep: async (ms) => { clock += ms; }, now: () => new Date(clock), randomId: () => `id${++ids}`,
    onEvent: (e) => m.events.push(e), onNotDelivered() {},
    safePhrase: { gate: () => m.phrase, available: () => true, use: () => { if (!m.phrase) return false; m.phrase = false; m.usedPhrase++; return true; } },
    ...o,
  });
  m.core = built.core;
  m.sleep = async (ms) => { clock += ms; };
  m.actions = createRecoveryActions({ card: st.card, core: () => m.core, callerId: () => m.caller, log: st.log, fencedRoles: FENCED, phraseCheck: () => true, report: (l) => m.lines.push(l) });
  m.records = () => st.log.readBack().records;
  return m;
}
const newDir = () => path.join(tmpRoot, `case-${++cases}`);
const LANE = (extra = {}) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: ['docs/a.md'], check: 'tests pass', tier: 1, context: 'the brief', ...extra });
const BRIEF = { brief: 'Keep the change small and run the whole suite. '.repeat(6), done_checks: ['the tests pass'] };
const at = (lane = 'l1', extra = {}) => ({ task_id: 'task-a', lane_id: lane, ...extra });

async function startLanes(m, lanes, task = 'task-a') {
  const p = await m.core.handle(m.caller, 'propose_plan', { task_id: task, title: 'A task', repo: 'AgentCommandCenter', lanes });
  assert.ok(p.ok, JSON.stringify(p.refusal));
  m.core.approve({ caller_id: m.caller, plan_id: p.ok.plan_id, lane_id: null, kind: 'start' });
  const out = [];
  for (const l of lanes) {
    if (l.tier === 3) m.phrase = true;
    const s = await m.core.handle(m.caller, 'start_pane', { plan_id: p.ok.plan_id, lane_id: l.lane_id });
    assert.ok(s.ok, JSON.stringify(s.refusal));
    out.push(s.ok.pane_id);
  }
  return out;
}
// A first run that starts `lanes` and stops, then the second run.
async function afterCrash(lanes, during, o) {
  const dir = newDir();
  const one = mako(dir);
  const panes = await startLanes(one, lanes);
  if (during) await during(one, panes);
  return { one, two: mako(dir, o), dir };
}

(async () => {
  await test('Restart brings the same session back, held to the same files, and the core knows the pane', async () => {
    const { one, two } = await afterCrash([LANE()]);
    assert.equal(two.actions.list().tasks.length, 1);
    assert.deepEqual(two.actions.list().tasks[0].restart, { ready: true, action: 'resume' });
    const r = await two.actions.restart(at());
    assert.equal(r.ok, true, JSON.stringify(r));
    const [req] = two.launches;
    assert.equal(req.resume, true);
    assert.equal(req.session_id, one.launches[0].session_id);
    assert.ok(!('files' in req) && !('files' in one.launches[0]), 'the files never go to the launcher, which refuses an unknown field');
    assert.deepEqual(two.actions.list().tasks, [], 'the row leaves the card');
    assert.deepEqual(two.writes, [], 'nothing is typed into it');
    assert.ok(two.events.some((e) => e.type === 'lane_restarted' && e.pane_id === r.pane_id));
    // The Composer owns it again: it can read it and brief it.
    assert.ok((await two.core.handle('composer-1', 'read_status', { pane_id: r.pane_id })).ok);
    assert.equal((await two.core.handle('someone-else', 'read_status', { pane_id: r.pane_id })).refusal.code, 'unknown_pane');
    const b = await two.core.handle('composer-1', 'send_brief', { pane_id: r.pane_id, ...BRIEF });
    assert.equal(b.ok && b.ok.delivery, 'delivered', JSON.stringify(b.refusal));
    // And its files still bind it.
    assert.equal((await two.core.onWorkerWrite(r.pane_id, '/w/AgentCommandCenter/docs/a.md')).allowed, true);
    const w = await two.core.onWorkerWrite(r.pane_id, '/w/AgentCommandCenter/docs/b.md');
    assert.equal(w.allowed, false);
    assert.equal(w.code, 'write_outside_lane');
  });

  await test('a lane restarted once can be restarted again after a second stop, with its files', async () => {
    const { two, dir } = await afterCrash([LANE()]);
    assert.equal((await two.actions.restart(at())).ok, true);
    const three = mako(dir);
    assert.deepEqual(three.actions.list().tasks[0].files, ['docs/a.md']);
    assert.equal((await three.actions.restart(at())).ok, true);
  });

  await test('a lane whose files are not on record is refused by name, and stays on the card', async () => {
    const dir = newDir();
    const { log } = composerStartup({ userDataDir: dir, leaseOk: true, fencedRoles: FENCED });
    log.append({ kind: 'intent', action: 'start', ...at(), provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, session_id: '00000000-0000-4000-8000-0000000000aa', repo: 'AgentCommandCenter' });
    log.append({ kind: 'state', ...at(), pane_id: 'pty-1', to: 'starting' });
    const m = mako(dir);
    const r = await m.actions.restart(at());
    assert.equal(r.code, 'files_not_on_record');
    const [shown] = m.actions.list().tasks;
    assert.equal(shown.restart.code, 'files_not_on_record');
    assert.equal(shown.resume_all.code, 'files_not_on_record');
    assert.deepEqual((await m.actions.resumeAll()).waiting.map((x) => x.code), ['files_not_on_record']);
    // The core refuses it by itself too, and never guesses who asked.
    const row = { ...at(), repo: 'AgentCommandCenter', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1 };
    await assert.rejects(m.core.restartRecovered({ caller_id: 'composer-1', row, auto: false }), /not on record/);
    await assert.rejects(m.core.restartRecovered({ caller_id: 'composer-1', row: { ...row, files: [] } }), /auto is true or false/);
    assert.equal(m.launches.length, 0);
    assert.equal(m.actions.list().tasks.length, 1);
    assert.equal((await m.actions.drop(at())).ok, true);
  });

  await test('Tier 2 waits for "start"; Tier 3 for the phrase typed for it; a click never stands in for the phrase', async () => {
    const { two } = await afterCrash([LANE({ tier: 2 }), LANE({ lane_id: 'l3', tier: 3, files: ['docs/c.md'] })]);
    assert.equal((await two.actions.restart(at())).code, 'tier_needs_start');
    assert.equal((await two.actions.restart(at('l1', { approval: 'phrase' }))).code, 'bad_request');
    assert.equal((await two.actions.restart(at('l1', { approval: 'start' }))).ok, true);
    assert.equal((await two.actions.restart(at('l3', { approval: 'start' }))).code, 'tier_needs_phrase');
    assert.equal(two.launches.length, 1);
    two.phrase = true;
    assert.equal((await two.actions.restart(at('l3'))).ok, true);
    assert.equal(two.usedPhrase, 1);
  });

  await test('a lane started further ahead, or with a bundle, than the mode now allows is not restarted', async () => {
    const lanes = [LANE({ build_ahead_depth: 2 }), LANE({ lane_id: 'l2', files: ['docs/b.md'], issues: [10, 11] })];
    const { two, dir } = await afterCrash(lanes);
    assert.ok(two.records().filter((r) => r.kind === 'intent' && r.action === 'start').length === 2);
    two.mode = 'steady';
    for (const [id, why] of [['l1', /build/i], ['l2', /bundle/]]) {
      const r = await two.actions.restart(at(id));
      assert.equal(r.code, 'build_mode_limit');
      assert.match(r.reason, why);
    }
    const all = await two.actions.resumeAll();
    assert.deepEqual([all.restarted.length, all.refused.map((x) => x.code)], [0, ['build_mode_limit', 'build_mode_limit']]);
    assert.equal(two.launches.length, 0);
    two.mode = 'full_tilt';
    for (const id of ['l1', 'l2']) assert.equal((await two.actions.restart(at(id))).ok, true);
    for (const req of two.launches) assert.ok(!('build_ahead_depth' in req) && !('issues' in req), 'the launcher never gets them');
    // The restart keeps them on record, so a second stop loses nothing.
    const three = mako(dir);
    three.mode = 'steady';
    for (const id of ['l1', 'l2']) assert.equal((await three.actions.restart(at(id))).code, 'build_mode_limit');
  });
  await test('the checks of a start run on a restart: pause, rail, build mode, running files, 3 agents, a newer plan', async () => {
    const four = ['l1', 'l2', 'l3'].map((id, i) => LANE({ lane_id: id, files: [`docs/${i}.md`] }));
    const { two } = await afterCrash(four);
    await two.core.pauseAll('button');
    assert.equal((await two.actions.restart(at())).code, 'paused');
    assert.equal(two.actions.list().tasks[0].restart.code, 'paused');
    await two.core.resumeAll('button');
    two.rail = [];
    assert.equal((await two.actions.restart(at())).code, 'unknown_repo');
    two.rail = ['AgentCommandCenter'];
    two.mode = 'off';
    assert.equal((await two.actions.restart(at())).code, 'build_mode_limit');
    two.mode = 'full_tilt';
    assert.equal(two.launches.length, 0);
    // Another task's running lane writes docs/0.md.
    await startLanes(two, [LANE({ lane_id: 'x1', files: ['Docs/0.md'] })], 'task-b');
    assert.equal((await two.actions.restart(at())).code, 'lane_conflict');
    // Three agents of the same task are running.
    await startLanes(two, ['n1', 'n2', 'n3'].map((id) => LANE({ lane_id: id, files: [`docs/${id}.md`] })));
    assert.equal((await two.actions.restart(at('l2'))).code, 'agent_cap_reached');
    // A plan made since Mako started names the same lane of the same task.
    assert.ok((await two.core.handle('composer-1', 'propose_plan', { task_id: 'task-a', title: 'Again', repo: 'AgentCommandCenter', lanes: [LANE({ lane_id: 'l3', files: ['docs/z.md'] })] })).ok);
    const r = await two.actions.restart(at('l3'));
    assert.equal(r.code, 'lane_conflict');
    assert.match(r.reason, /made since Mako started/);
    assert.equal(two.actions.list().tasks.length, 3, 'every refused row stays');
  });

  await test('Resume all restarts only the Tier 1 lanes cut off mid-work, and says why the others wait', async () => {
    const lanes = [LANE(), LANE({ lane_id: 'l2', files: ['docs/2.md'] }), LANE({ lane_id: 'l3', files: ['docs/3.md'], tier: 2 })];
    const { two } = await afterCrash(lanes, async (one, panes) => {
      // l2 writes outside its files, so the core stops it for Blue; then its pane goes with Mako.
      assert.equal((await one.core.onWorkerWrite(panes[1], '/w/AgentCommandCenter/docs/other.md')).allowed, false);
      one.st.log.append({ kind: 'state', ...at('l2'), pane_id: panes[1], to: 'gone' });
    });
    const shown = Object.fromEntries(two.actions.list().tasks.map((t) => [t.lane_id, t.resume_all]));
    assert.equal(shown.l1.restarts, true);
    assert.equal(shown.l2.code, 'waits_on_blue');
    assert.match(shown.l2.reason, /lane stopped/);
    assert.equal(shown.l3.code, 'tier_needs_start');
    const r = await two.actions.resumeAll();
    assert.deepEqual(r.restarted.map((x) => x.lane_id), ['l1']);
    assert.deepEqual(r.waiting.map((x) => [x.lane_id, x.code]), [['l2', 'waits_on_blue'], ['l3', 'tier_needs_start']]);
    assert.deepEqual(r.refused, []);
    assert.equal(two.launches.length, 1);
    assert.deepEqual(two.actions.list().tasks.map((t) => t.lane_id), ['l2', 'l3']);
    // Blue's own click still restarts the stopped one: he decides what happens next.
    assert.equal((await two.actions.restart(at('l2'))).ok, true);
  });

  await test('a lane whose last report came in is not restarted by Resume all; one briefed again after it is', async () => {
    const receipt = '```mako-receipt\n' + JSON.stringify({ v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [] }) + '\n```';
    const lanes = [LANE(), LANE({ lane_id: 'l2', files: ['docs/2.md'] })];
    const { two } = await afterCrash(lanes, async (one, panes) => {
      for (const p of panes) {
        assert.ok((await one.core.handle('composer-1', 'send_brief', { pane_id: p, ...BRIEF })).ok);
        one.message = receipt;
        one.live.get(p).state = 'turn_ended';
        await one.core.onPaneState(p, 'turn_ended');
        const rr = await one.core.handle('composer-1', 'read_receipt', { pane_id: p });
        assert.equal(rr.ok && rr.ok.receipt_state, 'ok', JSON.stringify(rr));
      }
      const again = await one.core.handle('composer-1', 'send_brief', { pane_id: panes[1], ...BRIEF });
      assert.ok(again.ok, JSON.stringify(again.refusal));
    });
    const r = await two.actions.resumeAll();
    assert.deepEqual(r.restarted.map((x) => x.lane_id), ['l2']);
    assert.deepEqual(r.waiting.map((x) => [x.lane_id, x.code]), [['l1', 'already_reported']]);
  });

  await test('Resume all while paused restarts nothing, and keeps every row', async () => {
    const { two } = await afterCrash([LANE()]);
    await two.core.pauseAll('button');
    const r = await two.actions.resumeAll();
    assert.deepEqual(r.refused.map((x) => x.code), ['paused']);
    assert.equal(two.launches.length, 0);
    assert.equal(two.actions.list().tasks.length, 1);
  });

  await test('a launch that fails keeps the row, and the next click works; two clicks at once start one pane', async () => {
    const { two } = await afterCrash([LANE()]);
    two.launchAnswer = () => ({ ok: false, reason: 'lane-resume-not-wired' });
    const r = await two.actions.restart(at());
    assert.equal(r.code, 'launcher_guard_denied');
    assert.match(r.reason, /lane-resume-not-wired/);
    assert.equal(two.actions.list().tasks.length, 1);
    two.launchAnswer = null;
    two.launches.length = 0;
    const [a, b] = await Promise.all([two.actions.restart(at()), two.actions.restart(at())]);
    assert.equal(a.ok, true, JSON.stringify(a));
    assert.equal(b.code, 'in_progress');
    assert.equal(two.launches.length, 1);
    assert.equal((await two.actions.restart(at())).code, 'not_on_card');
  });

  await test('Drop is recorded and stays dropped after the next start; one that is not recorded keeps the row', async () => {
    const { two, dir } = await afterCrash([LANE()]);
    const bad = createRecoveryActions({ card: two.st.card, core: () => two.core, callerId: () => 'composer-1', log: { append: () => ({ ok: false, reason: 'disk full' }) }, fencedRoles: FENCED, phraseCheck: () => true, report() {} });
    const no = (await bad.drop(at()));
    assert.equal(no.code, 'not_recorded');
    assert.match(no.reason, /disk full/);
    assert.equal(bad.list().tasks.length, 1);
    assert.equal((await two.actions.drop(at())).ok, true);
    assert.deepEqual(two.actions.list().tasks, []);
    assert.equal((await two.actions.restart(at())).code, 'not_on_card');
    assert.equal(two.records().at(-1).kind, 'drop');
    assert.deepEqual(mako(dir).actions.list().tasks, []);
  });

  await test('without a started Composer or its pane, and for a request it does not know, a restart is refused by name', async () => {
    const { two } = await afterCrash([LANE()]);
    two.caller = null;
    assert.equal((await two.actions.restart(at())).code, 'no_composer_pane');
    const core = two.core;
    two.core = null;
    assert.equal((await two.actions.restart(at())).code, 'not_started');
    assert.equal(two.actions.list().tasks[0].restart.code, 'not_started');
    two.core = core; two.caller = 'composer-1';
    for (const bad of [null, [], 'x', {}, { task_id: 'task-a' }, at('l1', { files: ['x'] }), at('l1', { tier: 1 }), { task_id: '../x', lane_id: 'l1' }]) {
      assert.equal((await two.actions.restart(bad)).code, 'bad_request', JSON.stringify(bad));
      assert.equal((await two.actions.drop(bad)).code, 'bad_request');
    }
    assert.equal((await two.actions.drop(at('l1', { approval: 'start' }))).code, 'bad_request');
    assert.equal((await two.actions.restart(at('l9'))).code, 'not_on_card');
    assert.equal(two.launches.length, 0);
    assert.ok(two.lines.every((l) => /^\[composer\] a (restart|drop)( of task-a \/ l1)? was refused \([a-z_]+\)$/.test(l)), 'Logs name the lane and the code only');
  });

  await test('a fenced role is never restarted, by a click or by Resume all', async () => {
    const dir = newDir();
    const { log } = composerStartup({ userDataDir: dir, leaseOk: true, fencedRoles: FENCED });
    log.append({ kind: 'intent', action: 'start', ...at(), provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, role: 'web-scout', files: [], session_id: '00000000-0000-4000-8000-0000000000ab', repo: 'AgentCommandCenter' });
    log.append({ kind: 'state', ...at(), pane_id: 'pty-1', to: 'starting' });
    const m = mako(dir);
    assert.match((await m.actions.restart(at())).reason, /never resumed/);
    assert.deepEqual((await m.actions.resumeAll()).never, [at()]);
    assert.equal(m.launches.length, 0);
  });

  await test('Opus 5.5 at max effort restarts on Blue\'s click, never by itself', async () => {
    const dir = newDir();
    const { log } = composerStartup({ userDataDir: dir, leaseOk: true, fencedRoles: FENCED });
    log.append({ kind: 'intent', action: 'start', ...at(), provider: 'claude', model: 'opus-5.5', effort: 'max', tier: 1, files: [], session_id: '00000000-0000-4000-8000-0000000000ac', repo: 'AgentCommandCenter' });
    log.append({ kind: 'state', ...at(), pane_id: 'pty-1', to: 'starting' });
    const m = mako(dir);
    assert.equal(m.actions.list().tasks[0].resume_all.code, 'model_needs_ask');
    assert.deepEqual((await m.actions.resumeAll()).waiting.map((x) => x.code), ['model_needs_ask']);
    assert.equal((await m.actions.restart(at())).ok, true);
  });

  await test('a restarted Codex review shows its card, and its end is read (issue #706)', async () => {
    const events = [];
    let state = 'working';
    let receipt = { pane_id: 'pty-9', receipt_state: 'none', review_card: { lane_id: 'r1', state: 'running' } };
    const nope = async () => { throw new Error('not used'); };
    const codex = { start: nope, send: nope, interrupt: async (id) => ({ pane_id: id, sent: 'esc' }), resume: async () => ({ pane_id: 'pty-9' }),
      status: async (id) => ({ pane_id: id, state, since: '2026-12-28T08:00:00Z', model: 'gpt-5.5', effort: 'high', tier: 1 }), receipt: async () => receipt };
    const core = createDispatchCore({ log: { append: () => ({ ok: true }) }, adapters: { claude: codex, codex }, unguardedAdaptersForTests: true, repos: () => ['AgentCommandCenter'],
      buildMode: () => buildMode.effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date()), sleep: async () => {}, onEvent: (e) => events.push(e),
      sendPath: { send: nope, deliverQueued: async () => null, dropQueued: () => null, isQueued: () => false, queuedPanes: () => [] } });
    const row = { task_id: 'task-a', lane_id: 'r1', repo: 'AgentCommandCenter', provider: 'codex', model: 'gpt-5.5', effort: 'high', tier: 1, files: [] };
    await core.restartRecovered({ caller_id: 'composer-1', row, approval: null, auto: false });
    assert.equal(events.filter((e) => e.type === 'codex_review' && e.pane_id === 'pty-9').length, 1);
    state = 'turn_ended';
    receipt = { pane_id: 'pty-9', receipt_state: 'unreadable', reason: 'a failed review', review_card: { lane_id: 'r1', state: 'failed' } };
    await core.tickWatch();
    assert.equal(events.filter((e) => e.type === 'codex_review' && e.card.state === 'failed').length, 1);
    assert.equal(core.laneView('pty-9').failures, 1, 'the lane watch counted it');
    // Pause all that comes on while the launcher makes the pane: the review gets its Esc, and Blue is told.
    const escs = [];
    codex.interrupt = async (id) => { escs.push(id); return { pane_id: id, sent: 'esc' }; };
    codex.resume = async () => { await core.pauseAll('button'); escs.length = 0; return { pane_id: 'pty-10' }; };
    await core.restartRecovered({ caller_id: 'composer-1', row: { ...row, lane_id: 'r2' }, approval: null, auto: false });
    assert.deepEqual(escs, ['pty-10']);
    assert.ok(events.some((e) => e.type === 'warning' && e.pane_id === 'pty-10' && /started while Pause all came on/.test(e.warnings[0])));
  });

  const RECEIPT = (outcome) => '```mako-receipt\n' + JSON.stringify({ v: 1, outcome, files_changed: [], tests: [], open_questions: [], claims: [] }) + '\n```';
  async function turn(m, pane, outcome) {
    const b = await m.core.handle('composer-1', 'send_brief', { pane_id: pane, ...BRIEF });
    assert.ok(b.ok, JSON.stringify(b.refusal));
    m.message = RECEIPT(outcome);
    m.live.get(pane).state = 'turn_ended';
    await m.core.onPaneState(pane, 'turn_ended');
    assert.ok((await m.core.handle('composer-1', 'read_receipt', { pane_id: pane })).ok);
  }

  await test('a Pause all from before the stop refuses every restart until Resume all', async () => {
    const { two, dir } = await afterCrash([LANE()], (one) => one.core.pauseAll('button'));
    assert.equal(two.actions.list().paused.by, 'button');
    assert.equal(two.actions.list().tasks[0].restart.code, 'paused');
    const r = await two.actions.restart(at());
    assert.equal(r.code, 'paused');
    assert.match(r.reason, /was on when Mako stopped/);
    assert.equal(two.launches.length, 0);
    await two.core.pauseAll('button'); // the core starts paused too, once it reads its log
    assert.equal((await two.actions.resumeAll()).restarted.length, 0, 'still paused: nothing starts, and the old pause stays');
    assert.equal(two.actions.list().paused.by, 'button');
    await two.core.resumeAll('button');
    assert.equal((await two.actions.resumeAll()).restarted.length, 1);
    assert.equal(two.actions.list().paused, null);
    assert.equal(mako(dir).st.card.paused, null);
  });

  await test('a lane that failed once, twice, was held, or asked Blue waits for his click', async () => {
    const lanes = ['l1', 'l2', 'l3'].map((id) => LANE({ lane_id: id, files: [`docs/${id}.md`] }));
    const { two } = await afterCrash(lanes, async (one, panes) => {
      await turn(one, panes[0], 'failed');
      await turn(one, panes[1], 'failed');
      await turn(one, panes[1], 'failed');
      assert.equal((await one.core.handle('composer-1', 'send_brief', { pane_id: panes[1], ...BRIEF })).refusal.code, 'rebrief_limit_reached');
      const again = await one.core.handle('composer-1', 'send_brief', { pane_id: panes[0], ...BRIEF }); // cut off in its one re-brief
      assert.ok(again.ok, JSON.stringify(again.refusal));
      one.st.log.append({ kind: 'state', pane_id: panes[2], to: 'needs_you', reason: 'asked Blue a question (q-1)' });
    });
    const r = await two.actions.resumeAll();
    assert.deepEqual(r.waiting.map((x) => [x.lane_id, x.code]), [['l1', 'failed_before'], ['l2', 'waits_on_blue'], ['l3', 'waits_on_blue']]);
    assert.match(r.waiting[1].reason, /it last waited on you: lane failed twice/);
    assert.equal(two.launches.length, 0);
  });

  await test('a missing report counts only when the lane watch counted it: not mid-work, not after Pause all', async () => {
    const lanes = ['l1', 'l2'].map((id) => LANE({ lane_id: id, files: [`docs/${id}.md`] }));
    const brief = async (m, p) => assert.ok((await m.core.handle('composer-1', 'send_brief', { pane_id: p, ...BRIEF })).ok);
    const ended = async (m, p) => { m.live.get(p).state = 'turn_ended'; await m.core.onPaneState(p, 'turn_ended'); await m.sleep(20000); await m.core.tickWatch(); };
    const none = (m) => m.records().filter((e) => e.kind === 'receipt' && e.receipt_state === 'none');
    // Read while it works, then ended by Pause all's Esc: neither is a failure.
    const calm = await afterCrash(lanes, async (one, panes) => {
      for (const p of panes) await brief(one, p);
      await one.core.handle('composer-1', 'read_receipt', { pane_id: panes[0] });
      await one.core.pauseAll('button');
      await ended(one, panes[1]);
      await one.core.resumeAll('button');
      assert.equal(none(one).length, 2);
    });
    assert.equal((await calm.two.actions.resumeAll()).restarted.length, 2);
    // A turn that ended with no report is one: recorded once, and the lane waits for his click.
    const bad = await afterCrash([LANE()], async (one, [p]) => {
      await brief(one, p);
      await ended(one, p);
      assert.equal(one.core.laneView(p).failures, 1);
      assert.equal(none(one).filter((e) => e.counted_failed === true).length, 1);
      await brief(one, p); // its one re-brief, cut off
    });
    assert.deepEqual((await bad.two.actions.resumeAll()).waiting.map((x) => x.code), ['failed_before']);
  });

  await test('a drop clicked while this run\'s lane of the same name is launching waits, and writes nothing over it', async () => {
    const { two, dir } = await afterCrash([LANE()]);
    const p = await two.core.handle('composer-1', 'propose_plan', { task_id: 'task-a', title: 'Again', repo: 'AgentCommandCenter', lanes: [LANE({ files: ['docs/new.md'] })] });
    let dropped = null;
    let midLaunch = null;
    two.launchAnswer = async () => {
      dropped = two.actions.drop(at());
      await new Promise((r) => { setTimeout(r, 20); });
      midLaunch = mako(dir).actions.list().tasks.map((t) => t.files); // Mako stops here: the new start is still on the card
      assert.equal((await two.actions.drop(at())).code, 'in_progress');
      return { ok: true, pane_id: 'pty-7' };
    };
    assert.ok((await two.core.handle('composer-1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'l1' })).ok);
    assert.deepEqual(midLaunch, [['docs/new.md']]);
    assert.deepEqual(await dropped, { ok: true, recorded: false });
    assert.equal(two.records().filter((e) => e.kind === 'drop').length, 0);
    assert.deepEqual(mako(dir).actions.list().tasks.map((t) => t.files), [['docs/new.md']]);
  });

  await test('a question answered and a new brief sent: Resume all restarts that lane again', async () => {
    const { two } = await afterCrash([LANE()], async (one, [pane]) => {
      one.st.log.append({ kind: 'state', pane_id: pane, to: 'needs_you', reason: 'asked Blue a question (q-1)' });
      assert.ok((await one.core.handle('composer-1', 'send_brief', { pane_id: pane, ...BRIEF })).ok);
    });
    assert.equal((await two.actions.resumeAll()).restarted.length, 1);
  });

  await test('a report that came in still counts after a later read of it fails; a new brief clears it', async () => {
    const lanes = [LANE(), LANE({ lane_id: 'l2', files: ['docs/2.md'] })];
    const { two } = await afterCrash(lanes, async (one, panes) => {
      for (const p of panes) {
        await turn(one, p, 'done');
        one.st.log.append({ kind: 'receipt', pane_id: p, receipt_state: 'unreadable', reason: 'EBUSY' });
        one.st.log.append({ kind: 'receipt', pane_id: p, receipt_state: 'none' });
      }
      assert.ok((await one.core.handle('composer-1', 'send_brief', { pane_id: panes[1], ...BRIEF })).ok);
    });
    const r = await two.actions.resumeAll();
    assert.deepEqual(r.restarted.map((x) => x.lane_id), ['l2']);
    assert.deepEqual(r.waiting.map((x) => [x.lane_id, x.code]), [['l1', 'already_reported']]);
  });

  await test('a restart that got no pane keeps the marks after yet another stop', async () => {
    const lanes = ['l1', 'l2', 'l3'].map((id) => LANE({ lane_id: id, files: [`docs/${id}.md`] }));
    const { two, dir } = await afterCrash(lanes, async (one, panes) => {
      await one.core.onWorkerWrite(panes[0], '/w/AgentCommandCenter/docs/other.md');
      await turn(one, panes[1], 'done');
      await turn(one, panes[2], 'failed');
      assert.ok((await one.core.handle('composer-1', 'send_brief', { pane_id: panes[2], ...BRIEF })).ok);
    });
    two.launchAnswer = () => ({ ok: false, reason: 'lane-resume-not-wired' });
    for (const id of ['l1', 'l2', 'l3']) assert.equal((await two.actions.restart(at(id))).code, 'launcher_guard_denied');
    const r = await mako(dir).actions.resumeAll();
    assert.deepEqual(r.restarted, []);
    assert.deepEqual(r.waiting.map((x) => x.code), ['waits_on_blue', 'already_reported', 'failed_before']);
  });

  await test('dropping an old row never takes this run\'s lane of the same name off the next card', async () => {
    const { two, dir } = await afterCrash([LANE()]);
    await startLanes(two, [LANE({ files: ['docs/new.md'] })]);
    assert.equal((await two.actions.restart(at())).code, 'lane_conflict');
    assert.deepEqual((await two.actions.drop(at())), { ok: true, recorded: false });
    assert.deepEqual(two.actions.list().tasks, []);
    assert.deepEqual(mako(dir).actions.list().tasks.map((t) => t.files), [['docs/new.md']]);
  });

  await test('a restart and a start wait for each other: one file, one worker; and never a fourth agent', async () => {
    const slow = (m) => { let n = 0; m.launchAnswer = async (req) => { await new Promise((r) => { setTimeout(r, 20); }); const id = `slow-${++n}`; m.live.set(id, { pane_id: id, state: 'working', since: '2026-12-28T07:59:00Z', model: req.model, effort: req.effort, tier: req.tier }); return { ok: true, pane_id: id }; }; };
    const a = (await afterCrash([LANE()])).two;
    slow(a);
    const p = await a.core.handle('composer-1', 'propose_plan', { task_id: 'task-b', title: 'B', repo: 'AgentCommandCenter', lanes: [LANE({ lane_id: 'x1' })] });
    const [r, s] = await Promise.all([a.actions.restart(at()), a.core.handle('composer-1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'x1' })]);
    assert.equal(r.ok, true);
    assert.equal(s.refusal.code, 'lane_conflict');
    assert.equal(a.launches.length, 1);
    const b = (await afterCrash(['l1', 'l2'].map((id) => LANE({ lane_id: id, files: [`docs/${id}.md`] })))).two;
    await startLanes(b, ['n1', 'n2'].map((id) => LANE({ lane_id: id, files: [`docs/${id}.md`] })));
    slow(b);
    const both = await Promise.all([b.actions.restart(at('l1')), b.actions.restart(at('l2'))]);
    assert.deepEqual(both.map((x) => x.code || 'ok'), ['ok', 'agent_cap_reached']);
  });

  await test('a file that is sensitive, or a Codex lane that names files, is refused by the start\'s own checks', async () => {
    const { two } = await afterCrash([LANE()]);
    const row = { ...at('z1'), repo: 'AgentCommandCenter', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, files: ['.github/workflows/x.yml'] };
    const go = (x) => two.core.restartRecovered({ caller_id: 'composer-1', row: x, auto: false });
    await assert.rejects(go(row), (e) => e.code === 'launcher_guard_denied' && /sensitive path/.test(e.message));
    await assert.rejects(go({ ...row, provider: 'codex', model: 'gpt-5.5', files: ['docs/a.md'] }), (e) => e.code === 'invalid_arguments' && /read-only/.test(e.message));
    assert.equal(two.launches.length, 0);
  });

  await test('a card with no log still lists, and its Drop says why it can\'t', async () => {
    const { two } = { two: { card: { log: { state: 'unreadable' }, paused: null, tasks: [{ ...at(), tier: 1, true_state: 'pane_gone', files: [] }] } } };
    const a = createRecoveryActions({ card: two.card, core: () => null, callerId: () => null, log: null, fencedRoles: FENCED, phraseCheck: () => true, report() {} });
    assert.equal(a.list().tasks[0].restart.code, 'not_started');
    assert.equal((await a.drop(at())).code, 'not_recorded');
  });

  await test('a missing dependency is named', () => {
    const ok = { card: { tasks: [] }, core: () => null, callerId: () => null, log: { append() {} }, fencedRoles: FENCED, phraseCheck: () => true, report() {} };
    createRecoveryActions(ok);
    for (const k of Object.keys(ok)) assert.throws(() => createRecoveryActions({ ...ok, [k]: undefined }), /recovery actions need/, k);
  });

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  process.stdout.write(`recovery-actions.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})();
