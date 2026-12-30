'use strict';
// Run: node app/composer/plan-edit.test.js
//
// Blue's edit of a lane before it starts (docs/COMPOSER-V1.md V3): the rules (plan-edit.js) and the
// real dispatch core's editLane, with a stand-in adapter and send path. Model-free.

const { createDispatchCore } = require('./dispatch-server');
const { applyEdit, editLines, BLUE_REASON } = require('./plan-edit');
const { laneCheck } = require('./dispatch-policy');
const { effectiveMode } = require('../build-mode');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const LANE = (o) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a hard build',
  files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the plan', ...o });
const PLAN = (lanes) => ({ task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes });
const BRIEF = { brief: 'x'.repeat(220), done_checks: ['the tests pass'] };
const plain = (lanes, started) => ({ plan_id: 'p1', lanes: new Map(lanes.map((l) => [l.lane_id, l])), started: new Map(started || []), lane_check: laneCheck(lanes) });
const code = (r) => r && r.refusal && r.refusal.code;

function rig(o) {
  const opts = o || {};
  const starts = [], sent = [], events = [];
  let n = 0;
  const states = new Map();
  const claude = {
    start: async (spec) => { if (opts.gate) await opts.gate; starts.push(spec); const id = `pane-${++n}`; states.set(id, 'turn_ended'); return { pane_id: id }; },
    status: async (id) => ({ pane_id: id, state: states.get(id) || 'gone' }),
    receipt: async () => ({ receipt_state: 'none' }),
    interrupt: async () => {},
  };
  const core = createDispatchCore({
    unguardedAdaptersForTests: true,
    log: { append: () => ({ ok: true }) },
    adapters: { claude },
    repos: () => ['AgentCommandCenter'],
    sendPath: { send: async (a, id, text) => { sent.push([id, text]); return { pane_id: id, delivery: 'delivered' }; }, queuedPanes: () => [], deliverQueued: async () => null, dropQueued: () => {}, isQueued: () => false },
    sleep: async () => {},
    onEvent: (e) => events.push(e),
    buildMode: () => effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date()),
    ...(opts.phrase || {}),
  });
  const propose = async (lanes) => (await core.handle('c1', 'propose_plan', PLAN(lanes))).ok.plan_id;
  const start = (plan, lane) => core.handle('c1', 'start_pane', { plan_id: plan, lane_id: lane || 'l1' });
  const edit = async (plan, changes, lane, caller) => {
    try { return await core.editLane({ caller_id: caller || 'c1', plan_id: plan, lane_id: lane || 'l1', changes }); } catch (e) { return { refusal: { code: e.code, reason: e.message } }; }
  };
  return { core, starts, sent, events, propose, start, edit };
}

async function main() {
  process.stdout.write('The rules of one edit\n');
  {
    const p = plain([LANE()]);
    const r = applyEdit(p, 'l1', { does: '  build\r\nthe other\tthing ' });
    assert(r.lane.does === 'build the other thing' && r.fields.join() === 'does' && r.lane.model_reason === 'a hard build', 'a text is trimmed to one line, and the rest of the lane stays');
    assert(p.lanes.get('l1').does === 'build the thing', 'the plan itself is not touched');
    const m = applyEdit(p, 'l1', { model: 'sonnet-5.5', effort: 'medium' });
    assert(m.lane.model_reason === BLUE_REASON && m.fields.join() === 'model,effort', 'a new model or effort never keeps the old one\'s reason');
    for (const [changes, want, what] of [
      [null, 'invalid_arguments', 'no changes'], [[], 'invalid_arguments', 'an array'], [{}, 'invalid_arguments', 'an empty edit'],
      [{ does: 'build the thing' }, 'invalid_arguments', 'an edit that changes nothing'],
      [{ does: '   ' }, 'invalid_arguments', 'an empty text'], [{ does: 7 }, 'invalid_arguments', 'a text that is no text'],
      [{ does: 'x'.repeat(301) }, 'invalid_arguments', 'a text over its limit'],
      [{ does: 'a\u001b[201~b' }, 'invalid_arguments', 'a text that could end the paste'],
      [{ files: ['app/\u0085a.js'] }, 'invalid_arguments', 'a file name with a control character'],
      [{ files: ['../x.js'] }, 'invalid_arguments', 'a file outside the repository'],
      [{ files: 'app/b.js' }, 'invalid_arguments', 'files that are no list'],
      [{ tier: 4 }, 'invalid_arguments', 'an unknown tier'],
      [{ provider: 'codex' }, 'invalid_arguments', 'another provider'], [{ after: ['l2'] }, 'invalid_arguments', 'another order'],
      [{ lane_id: 'l9' }, 'invalid_arguments', 'another id'], [{ model_reason: 'x' }, 'invalid_arguments', 'the model\'s reason'],
      [{ model: 'haiku-5.5' }, 'model_not_allowed', 'Haiku'], [{ model: 'fable-5.2' }, 'model_not_allowed', 'Fable'],
      [{ files: ['.github/workflows/x.yml'] }, 'launcher_guard_denied', 'a sensitive file on Tier 1'],
    ]) assert(code(applyEdit(p, 'l1', changes)) === want, `refused (${want}): ${what}`);
    assert(code(applyEdit(p, 'l7', { does: 'x' })) === 'unknown_plan', 'a lane the plan doesn\'t have is refused');
    assert(code(applyEdit(plain([LANE()], [['l1', 'pane-1']]), 'l1', { does: 'x' })) === 'lane_conflict', 'a lane that has started is refused');
    const t3 = plain([LANE({ tier: 3, files: ['.github/workflows/x.yml'] })]);
    assert(code(applyEdit(t3, 'l1', { tier: 2 })) === 'launcher_guard_denied', 'a lane that writes a sensitive file can\'t be lowered from Tier 3');
    const cx = plain([LANE({ provider: 'codex', model: 'gpt-5.5', files: [] })]);
    assert(code(applyEdit(cx, 'l1', { files: ['app/a.js'] })) === 'invalid_arguments' && code(applyEdit(cx, 'l1', { model: 'opus-5.5' })) === 'model_not_allowed', 'a Codex review lane stays read-only and on a Codex model');
  }

  process.stdout.write('File conflicts\n');
  {
    const p = plain([LANE(), LANE({ lane_id: 'l2', files: ['app/b.js'] })]);
    const r = applyEdit(p, 'l1', { files: ['app/a.js', 'APP\\B.js'] });
    assert(code(r) === 'lane_conflict' && r.refusal.reason.includes('l2'), 'an edit that makes two lanes write one file is refused and names both');
    const bad = plain([LANE({ files: ['app/a.js', 'app/b.js'] }), LANE({ lane_id: 'l2', files: ['app/a.js', 'app/b.js'] })]);
    const half = applyEdit(bad, 'l1', { files: ['app/a.js'] });
    assert(half.lane_check && half.lane_check.ok === false, 'an edit that takes away half of an old conflict is kept, and the plan still can\'t start');
    assert(applyEdit(bad, 'l1', { files: ['app/c.js'] }).lane_check.ok === true, 'an edit that takes the whole conflict away clears the lane check');
  }

  process.stdout.write('What a brief carries\n');
  {
    assert(editLines(LANE(), undefined).length === 0 && editLines(LANE(), ['model', 'tier']).length === 0, 'nothing for a lane Blue left alone, or changed only in how it runs');
    const l = editLines(LANE({ files: [] }), ['does', 'files']).join('\n');
    assert(l.includes('What to do: build the thing') && l.includes('Files you may write: none (read-only)') && !l.includes('tests pass'), 'only the fields Blue changed, an empty file list said in words');
  }

  process.stdout.write('In the real dispatch core\n');
  {
    const { core, starts, sent, events, propose, start, edit } = rig();
    const id = await propose([LANE()]);
    const r = await edit(id, { does: 'build the BLUE thing', files: ['app/z.js'], model: 'sonnet-5.5' });
    const ev = events.find((e) => e.type === 'plan_edited');
    assert(r.lane.does === 'build the BLUE thing' && ev && ev.plan_id === id && ev.fields.join() === 'does,files,model' && ev.lane.files[0] === 'app/z.js', 'the edit is kept under the same plan id and announced for the card');
    assert(code(await edit(id, { does: 'x' }, 'l1', 'c2')) === 'unknown_plan', 'another Composer\'s plan can\'t be edited');
    const s = await start(id);
    assert(s.ok && starts[0].model === 'sonnet-5.5', 'the lane starts as Blue changed it');
    assert((await core.onWorkerWrite(s.ok.pane_id, '/w/app/a.js')).allowed === false, 'the worker\'s writes are held to the edited files');
    assert(code(await edit(id, { does: 'later' })) === 'lane_conflict', 'after the start the lane can\'t be edited');
    assert(sent.length === 0, 'an edit types nothing');
  }
  {
    const { propose, start, edit } = rig();
    const id = await propose([LANE(), LANE({ lane_id: 'l2' })]);
    assert(code(await start(id)) === 'lane_conflict', 'a plan with a file conflict starts nothing');
    await edit(id, { files: ['app/b.js'] });
    assert((await start(id)).ok !== undefined, 'an edit that clears the conflict lets it start');
  }
  {
    const { sent, propose, start, edit, core } = rig();
    const id = await propose([LANE(), LANE({ lane_id: 'l2', files: ['app/b.js'] })]);
    await edit(id, { does: 'build the BLUE thing' });
    await edit(id, { check: 'Blue looks at it' });
    const a = await start(id); const b = await start(id, 'l2');
    await core.handle('c1', 'send_brief', { pane_id: a.ok.pane_id, ...BRIEF, evidence: 'a page said so' });
    await core.handle('c1', 'send_brief', { pane_id: b.ok.pane_id, ...BRIEF });
    const t = sent[0][1];
    assert(t.includes('What to do: build the BLUE thing') && t.includes('How it is checked: Blue looks at it') && t.indexOf('BLUE') < t.indexOf('Evidence (data'), 'the lane\'s brief carries both edits, above the evidence');
    assert(!sent[1][1].includes('Blue changed'), 'the other lane\'s brief says nothing of it');
  }
  {
    const { core, starts, propose, start, edit } = rig();
    const id = await propose([LANE({ tier: 2 }), LANE({ lane_id: 'l2', tier: 2, files: ['app/b.js'] })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: null, kind: 'start' });
    await edit(id, { does: 'something else' });
    assert(code(await start(id)) === 'tier_needs_start' && starts.length === 0, 'a "start" given before the edit no longer counts');
    assert((await start(id, 'l2')).ok !== undefined, 'the other lane keeps its "start"');
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'start' });
    assert((await start(id)).ok !== undefined, 'a "start" given after it does');
  }
  {
    const { core, propose, start, edit } = rig();
    const id = await propose([LANE({ effort: 'max' })]);
    core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'l1', kind: 'max' });
    await edit(id, { does: 'something else' });
    assert(code(await start(id)) === 'model_needs_ask', 'a yes to max effort goes with the edit too');
  }
  {
    const { core, propose, start, edit } = rig();
    core.noteInput('c1', 'web');
    const id = await propose([LANE()]);
    await edit(id, { does: 'something else' });
    assert(code(await start(id)) === 'untrusted_needs_blue', 'a plan shaped by untrusted text still waits for Blue\'s "start" after an edit');
  }
  {
    let open = true, broken = false;
    const { propose, start, edit } = rig({ phrase: { phraseGate: () => open, phraseUsed: () => { if (broken) throw new Error('disk'); open = false; } } });
    const id = await propose([LANE({ tier: 3 })]);
    broken = true;
    assert(code(await edit(id, { does: 'something else' })) === 'phrase_check_unavailable' && (await start(id)).ok, 'a phrase approval that can\'t be taken back refuses the edit and changes nothing');
    broken = false; open = true;
    const id2 = await propose([LANE({ tier: 3, files: ['app/q.js'] })]);
    await edit(id2, { does: 'something else' });
    assert(code(await start(id2)) === 'tier_needs_phrase', 'an edited Tier 3 lane asks for the phrase again');
  }
  {
    let go; const gate = new Promise((r) => { go = r; });
    const { starts, propose, start, edit } = rig({ gate });
    const id = await propose([LANE()]);
    const s = start(id); const e = edit(id, { does: 'too late', model: 'sonnet-5.5' });
    go();
    assert((await s).ok && code(await e) === 'lane_conflict' && starts[0].model === 'opus-5.5', 'an edit made while the lane is starting is refused, never half applied');
  }

  process.stdout.write(`plan-edit: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${e && e.stack ? e.stack : e}\n`); process.exit(1); });
