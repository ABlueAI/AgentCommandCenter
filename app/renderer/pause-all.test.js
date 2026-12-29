'use strict';
// Run: node app/renderer/pause-all.test.js
// S19: what Pause all does to the panes. Writes are counted at the boundary the app passes in
// (cc.ptyWrite); the real-renderer check is in shell-nav-app-integration.test.js.

const P = require('./pause-all');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

function setup(opts) {
  const writes = [], logs = [], notes = [], durations = [];
  let live = ['pty1', 'pty2', 'pty3', 'pty4', 'pty5', 'pty6'];
  const p = P.createPauseAll({
    write: (id, data) => { if (opts && opts.failOn === id) throw new Error('gone'); writes.push([id, data]); },
    livePanes: () => { if (opts && opts.listThrows) throw new Error('x'); return live; },
    log: (l) => logs.push(l), notify: (t, ms) => { notes.push(t); durations.push(ms); },
  });
  return { p, writes, logs, notes, durations, setLive: (l) => { live = l; } };
}

process.stdout.write('\npausing\n');
{
  const { p, writes, logs, notes } = setup();
  p.noteView({ paneId: 'pty1', state: 'working' });
  p.noteView({ paneId: 'pty2', state: 'attention' });
  p.noteView({ paneId: 'pty3', state: 'turn ended' });
  p.noteView({ paneId: 'pty4', state: 'idle' });
  p.noteView({ paneId: 'pty5', state: 'working' });
  p.noteView({ paneId: 'pty7', state: 'working' }); // no longer live
  // pty6 has no status at all (a shell pane)
  const r = p.setPaused('2026-11-26T08:30:00.000Z');
  eq(writes, [['pty1', '\u001b'], ['pty5', '\u001b']], 'only working panes get Esc, once each, and only live ones');
  eq(r.untouched, 3, 'waiting and idle panes are left as they are');
  eq(r.noStatus, ['pty6'], 'a pane with no Claude status is not interrupted, and is counted');
  eq(r.waiting, ['pty2', 'pty3'], 'the panes waiting on Blue (needs you, turn ended) are counted apart; idle is not');
  assert(logs.some((l) => l.includes('3 not working, left as they are (2 waiting on you: pty2, pty3)')), 'Logs names the waiting panes');
  assert(notes.some((n) => n.includes('2 panes are waiting on you, so they were left as they are.')), 'the notice counts them in plain words');
  assert(p.isPaused(), 'paused');
  assert(logs.some((l) => l.includes('Esc requested for 2 working pane(s)') && l.includes('delivery not confirmed') && l.includes('nothing killed')), 'the log says what was requested, that delivery isn\'t confirmed, and that nothing was killed');
  assert(logs.some((l) => l.includes('1 with no Claude status, not interrupted (pty6)')), 'and names the pane with no status');
  assert(notes.some((n) => n.includes('Esc requested for 2') && n.includes('1 pane(s) have no Claude status')), 'Blue sees both');
  p.setPaused('2026-11-26T08:30:00.000Z');
  eq(writes.length, 2, 'a repeated "on" sends nothing more');
  assert(p.refuseStart('Builder'), 'nothing new starts while paused');
  assert(logs.some((l) => l.includes('refused to start Builder')) && notes.some((n) => n.includes('Resume all')), 'the refusal is visible');
  const before = writes.length;
  const rr = p.setPaused(null);
  eq(writes.length, before, 'Resume all sends nothing');
  assert(rr.changed && !p.isPaused(), 'resumed');
  assert(!p.refuseStart('Builder'), 'new panes start again');
}

process.stdout.write('\none pane waiting, none waiting\n');
{
  const one = setup();
  one.setLive(['pty1', 'pty2']);
  one.p.noteView({ paneId: 'pty1', state: 'working' });
  one.p.noteView({ paneId: 'pty2', state: 'attention' });
  one.p.setPaused('2026-11-26T08:30:00.000Z');
  assert(one.notes.some((n) => n.includes('1 pane is waiting on you, so it was left as it is.')), 'one waiting pane is said in the singular');
  eq(one.durations, [10000], 'and the notice stays up 10 seconds when a pane waits on Blue');
  const none = setup();
  none.setLive(['pty1', 'pty4']);
  none.p.noteView({ paneId: 'pty1', state: 'working' });
  none.p.noteView({ paneId: 'pty4', state: 'idle' });
  const r = none.p.setPaused('2026-11-26T08:30:00.000Z');
  eq(r.waiting, [], 'an idle pane is not waiting on Blue');
  assert(none.notes.every((n) => !n.includes('waiting on you')) && none.logs.every((l) => !l.includes('waiting on you')), 'and nothing says so when none waits');
  eq(none.durations, [6000], 'and the notice stays its usual 6 seconds');
}

process.stdout.write('\na restored pause and failures\n');
{
  const { p, writes, logs } = setup();
  p.noteView({ paneId: 'pty1', state: 'working' });
  p.setPaused('2026-11-26T08:30:00.000Z', { restored: true });
  eq(writes, [], 'a pause restored at startup sends no Esc');
  assert(p.isPaused() && p.refuseStart(), 'but still refuses new panes');
  assert(logs.some((l) => l.includes('restored at startup')), 'and says so');
}
{
  const { p, writes, logs, notes } = setup({ failOn: 'pty1' });
  p.noteView({ paneId: 'pty1', state: 'working' });
  p.noteView({ paneId: 'pty2', state: 'working' });
  const r = p.setPaused('t');
  eq([r.escaped, r.failed], [['pty2'], ['pty1']], 'a failed write is reported, the others still get Esc');
  assert(logs.some((l) => l.includes('pty1') && l.includes('write-failed')), 'the failure is logged');
  assert(notes.some((n) => n.includes('1 could not be interrupted')), 'and Blue is told');
  eq(writes, [['pty2', '\u001b']], 'nothing else was written');
}
{
  const { p, writes, notes } = setup({ listThrows: true });
  p.noteView({ paneId: 'pty1', state: 'working' });
  p.setPaused('t');
  eq(writes, [], 'no pane list: no Esc');
  assert(notes.some((n) => n.includes('could not list the panes')), 'and Blue is told none were interrupted');
  assert(p.isPaused(), 'the pause itself still holds');
}

process.stdout.write('\na status that aged out\n');
{
  const { p, writes } = setup();
  p.noteView({ paneId: 'pty1', state: 'working' });
  assert(p.noteView({ paneId: 'pty1', state: 'unknown', reason: 'stale' }) === false, 'a stale view is not a change');
  p.setPaused('t');
  eq(writes, [['pty1', '\u001b']], 'a working pane whose status aged out during a long tool call still gets Esc');
}

process.stdout.write('\nClaude status off\n');
{
  const { p, writes, notes } = setup();
  p.noteView({ paneId: 'pty1', state: 'unknown' });
  const r = p.setPaused('t');
  eq(writes, [], 'with no trusted status anywhere, nothing is interrupted');
  eq(r.noStatus.length, 6, 'and every live pane is counted as having no status');
  assert(notes.some((n) => n.includes('6 pane(s) have no Claude status')), 'so Blue knows why none were interrupted');
}

process.stdout.write('\nstatus tracking\n');
{
  const { p, writes } = setup();
  p.noteView({ paneId: 'pty1', state: 'working' });
  p.noteView({ paneId: 'pty1', state: 'attention' });
  eq(p.stateOf('pty1'), 'attention', 'the latest status wins');
  p.noteView({ paneId: 'pty2', state: 'working' });
  p.forget('pty2');
  eq(p.stateOf('pty2'), null, 'a closed pane is forgotten');
  assert(!p.noteView(null) && !p.noteView({ paneId: 3 }), 'a malformed view is ignored');
  p.noteView({ paneId: 'pty3', state: 42 });
  eq(p.stateOf('pty3'), 'unknown', 'a bad state word counts as unknown');
  p.setPaused('t');
  eq(writes, [], 'none of them was working, so nothing was sent');
}
{
  let threw = 0;
  try { P.createPauseAll({ livePanes: () => [] }); } catch { threw += 1; }
  try { P.createPauseAll({ write: () => {} }); } catch { threw += 1; }
  eq(threw, 2, 'a missing write or pane list is refused');
}

// Issue #1153: Claude Code keeps reading "needs you" while a command Blue has just allowed runs.
const { readPrompt } = require('./brain-stage.js');
const QUESTION = ['Bash command', '  npm test', 'Do you want to proceed?', '❯ 1. Yes', '  2. Yes, and don\'t ask again for npm test', '  3. No, and tell Claude what to do differently (esc)', '', 'Esc to cancel · Tab to amend'];
const RUNNING = ['● Bash(npm test)', '  ⎿  Running…', '────────', '❯', '────────', '  ? for shortcuts'];
function asked(screen, o) {
  const s = { writes: [], logs: [], notes: [], screen };
  s.p = P.createPauseAll({
    write: (id, data) => s.writes.push([id, data]), livePanes: () => ['pty1'], log: (l) => s.logs.push(l), notify: (t) => s.notes.push(t),
    questionOpen: () => P.questionOnScreen(s.screen, readPrompt), ...(o || {}),
  });
  s.p.noteView({ paneId: 'pty1', state: 'working' });
  s.p.noteView({ paneId: 'pty1', state: 'attention' });
  return s;
}
const ONE = [['pty1', '\u001b']];
process.stdout.write('\na command Blue allowed while the pane read "needs you" (issue #1153)\n');
for (const [key, name] of [['1', 'the digit'], ['\r', 'Enter'], ['y', 'y']]) {
  const s = asked(QUESTION);
  s.p.noteInput('pty1', key);
  s.screen = RUNNING;
  s.p.noteView({ paneId: 'pty1', state: 'attention' }); // the heartbeat repeats it
  const r = s.p.setPaused('t');
  eq(s.writes, ONE, `answered with ${name}, it runs on: one Esc`);
  eq([r.answered, r.waiting, r.untouched], [['pty1'], [], 0], 'and it isn\'t counted as waiting on Blue');
  assert(s.logs.some((l) => l.includes('Esc requested for 1 working pane(s)') && l.includes('(pty1 still read "needs you", but ran on after your answer)')), 'Logs says why it got Esc');
  s.p.setPaused(null); s.p.setPaused('t2');
  eq(s.writes, ONE, 'a second Pause all, with nothing answered since, sends no second Esc');
}
{
  const leaves = (label, s) => { const r = s.p.setPaused('t'); eq([s.writes, r.waiting], [[], ['pty1']], label); };
  leaves('a question nobody answered is left alone, even when the screen shows none', asked(RUNNING));
  let s = asked(QUESTION); s.p.noteInput('pty1', '\r');
  leaves('a question still on the screen is left alone (a second one came up)', s);
  s = asked(QUESTION); s.p.noteInput('pty1', '\u001b[B'); s.screen = RUNNING;
  leaves('an arrow key is no answer', s);
  s = asked(QUESTION); s.p.noteInput('pty1', '\u001b'); s.screen = RUNNING;
  leaves('Esc is no answer', s);
  s = asked(QUESTION); s.p.noteInput('pty1', '1'); s.p.noteInput('pty1', '\u001b'); s.screen = RUNNING;
  leaves('allowed, then stopped by Blue\'s own Esc: no second Esc (it opens the rewind menu)', s);
  s = asked(QUESTION); s.p.noteInput('pty1', '1'); s.screen = null;
  leaves('a screen that can\'t be read is left alone', s);
  s = asked(QUESTION, { questionOpen: () => { throw new Error('x'); } }); s.p.noteInput('pty1', '1');
  leaves('a screen read that throws is left alone', s);
  assert(s.logs.some((l) => l.includes('screen-failed')), 'and that is in Logs');
  s = asked(QUESTION, { questionOpen: undefined }); s.p.noteInput('pty1', '1');
  leaves('without a way to read the screen, as before', s);
  s = asked(RUNNING);
  s.p.noteView({ paneId: 'pty1', state: 'turn ended' }); s.p.noteView({ paneId: 'pty1', state: 'attention' }); s.p.noteInput('pty1', '1');
  leaves('the reminder of a finished pane is no question, whatever Blue types there', s);
  s = asked(QUESTION); s.p.noteInput('pty1', '1'); s.screen = RUNNING;
  s.p.noteView({ paneId: 'pty1', state: 'working' }); s.p.noteView({ paneId: 'pty1', state: 'attention' });
  leaves('an answer counts for its own question only', s);
}
{
  const s = asked(QUESTION); s.p.noteInput('pty1', '1'); s.screen = RUNNING;
  s.p.setPaused('t', { restored: true });
  eq(s.writes, [], 'a restored pause still sends nothing');
}
{
  const open = (lines) => P.questionOnScreen(lines, readPrompt);
  eq([open(QUESTION), open(RUNNING), open(null), open([])], [true, false, true, false], 'a question, none, no lines to read, an empty screen');
  assert(open(['Do you want to proceed?', '> 1. Yes', '  2. No']), 'a menu drawn with ">" (Windows) counts');
  assert(open(['  2. Yes, and', '     wrapped', '  3. No', '', 'Esc to cancel · Tab to amend']), 'and so does the lower part of one in a low pane');
}

// S80 part 3: the Composer pauses with Blue's button (app/composer/pause-link.js answers).
function composerSetup(answer, over) {
  const s = { writes: [], notes: [], logs: [], calls: [], shown: [] };
  s.p = P.createPauseAll({
    write: (id, data) => s.writes.push([id, data]), livePanes: () => ['pty1', 'lane1'],
    log: (l) => s.logs.push(l), notify: (t) => s.notes.push(t),
    composerPause: (on) => { s.calls.push(on); return answer(on); }, showPaused: (since) => s.shown.push(since), ...(over || {}),
  });
  s.p.noteComposerLane('lane1');
  for (const id of ['pty1', 'lane1']) s.p.noteView({ paneId: id, state: 'working' });
  return s;
}
const settle = () => new Promise((r) => setImmediate(r));
const ESC1 = [['pty1', '\u001b']];
const ESC2 = [['pty1', '\u001b'], ['lane1', '\u001b']];

async function composerCases() {
  process.stdout.write('\nthe Composer pauses with it\n');
  {
    const s = composerSetup(async (on) => ({ ok: true, handled: true, paused: on }));
    s.p.setPaused('t');
    await settle();
    eq(s.calls, [true], 'the click is passed on once');
    eq(s.writes, ESC1, 'the Composer\'s lane gets its one Esc from the Composer, not a second one from here');
    s.p.setPaused(null);
    await settle();
    eq(s.calls, [true, false], 'Resume all is passed on too');
  }
  {
    const s = composerSetup(async (on) => ({ ok: true, handled: true, paused: on }), { questionOpen: () => false });
    s.p.noteView({ paneId: 'lane1', state: 'attention' });
    s.p.noteInput('lane1', '1');
    s.p.setPaused('t');
    await settle();
    eq(s.writes, ESC2, 'issue #1153: a lane Blue has answered gets its Esc from here: the Composer leaves a lane that reads "needs you" alone');
  }
  {
    const s = composerSetup(async () => ({ ok: true, handled: false }));
    s.p.setPaused('t');
    await settle();
    eq(s.writes, ESC2, 'a Composer that isn\'t running leaves its lanes to this module');
  }
  for (const [what, answer] of [['refuses', async () => ({ ok: false, reason: 'no' })], ['rejects', () => Promise.reject(new Error('no'))], ['throws', () => { throw new Error('no'); }]]) {
    const s = composerSetup(answer);
    s.p.setPaused('t');
    await settle();
    eq(s.writes, ESC2, `a pause call that ${what} still interrupts its lanes`);
    assert(s.notes.some((n) => n.includes('could not be paused')) && s.logs.some((l) => l.includes('did not reach the Composer (no)')), 'and Blue is told, with the cause in Logs');
    s.p.setPaused(null);
    await settle();
    eq(s.shown.length, 1, `a resume call that ${what} puts the paused banner back`);
  }
  {
    let answer;
    const s = composerSetup((on) => (on ? new Promise((r) => { answer = r; }) : Promise.resolve({ ok: true, handled: true })));
    s.p.setPaused('t');
    s.p.setPaused(null);
    answer({ ok: false, reason: 'late' });
    await settle();
    eq(s.writes, ESC1, 'an answer Blue has overtaken by Resume all sends no late Esc');
    assert(s.logs.some((l) => l.includes('(late); a later click replaced it')), 'but its problem is in Logs');
  }
  {
    const s = composerSetup(async () => ({ ok: true, handled: true }), { livePanes: () => { throw new Error('x'); } });
    s.p.setPaused('t');
    await settle();
    eq(s.calls, [true], 'a pane list that can\'t be read still pauses the Composer');
    const w = composerSetup(async () => ({ ok: true, handled: false }), { write: (id) => { if (id === 'lane1') throw new Error('gone'); } });
    w.p.setPaused('t');
    await settle();
    assert(w.notes.some((n) => n.includes('1 Composer lane(s) could not be interrupted')), 'a lane that could not be interrupted is said');
  }
  {
    const s = composerSetup(async () => ({ ok: true, handled: true }));
    s.p.setPaused('t', { fromComposer: true });
    await settle();
    eq(s.writes, ESC1, 'a pause the Composer made interrupts Blue\'s working panes, not its own lanes again');
    eq(s.calls, [], 'and is not told back to it');
    assert(s.p.refuseStart('Builder'), 'and nothing new starts');
    const r = composerSetup(async () => ({ ok: true }));
    r.p.setPaused('t', { restored: true });
    await settle();
    eq([r.writes, r.calls], [[], []], 'a restored pause sends nothing and tells nobody');
  }
  {
    const m = (state, paused, overtaken) => {
      const got = [];
      const r = P.matchComposer(state, { overtaken: () => overtaken === true, isPaused: () => paused, show: (since, o) => got.push(['show', since, o]),
        tellComposer: (on) => got.push(['tell', on]), log: () => {}, notify: (t) => got.push(['note', t]) });
      return [r, got];
    };
    eq(m({ on: false, paused: true }, false), ['off', []], 'opening with the Composer off changes nothing');
    eq(m({ on: true, paused: true, since: 't' }, false), ['paused', [['show', 't', { restored: true }]]], 'opening while the Composer is paused shows the banner');
    eq(m({ on: true, paused: true, since: 't', reason: 'Why' }, true), ['paused', [['note', 'Choose Resume all to go on. Why.']]], 'and says why it started paused');
    eq(m({ on: true, paused: false }, true), ['told', [['tell', true]]], 'a pause only the window knows is passed on');
    eq(m({ on: true, paused: false }, false), ['running', []], 'both running: nothing to do');
    eq(m({ on: true, paused: true }, false, true), ['overtaken', []], 'a click made since wins');
  }
}

composerCases().catch((e) => { process.stderr.write(`${e.stack}\n`); failed += 1; }).then(() => {
process.stdout.write(`\npause-all: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
});
