'use strict';
// Run: node app/renderer/dispatch-log.test.js
// S82: the control room's dispatch log (V5) from a fixture event log: who started what, when, with
// which model, and why; newest first; a resume is its own row; the lane's current state follows its
// own pane only; records it can't read are counted, never dropped silently; text only in the DOM.
// The fixture is checked against the real record schema, so it can't drift from S76's format.

const L = require('./dispatch-log');
const { schemas } = require('../composer/contracts');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

let seq = 0;
const at = (m) => `2026-12-09T09:${String(m).padStart(2, '0')}:00.000Z`;
const rec = (m, r) => ({ v: 1, seq: (seq += 1), at: at(m), ...r });
const intent = (m, action, lane, extra) => rec(m, { kind: 'intent', action, task_id: 'video', lane_id: lane, provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, ...extra });
const PAD = `\n${'Context for the worker, kept short in the list but long enough for the brief schema. '.repeat(3)}`;
const BRIEF_A = `# Add SRT captions to Video Scout\nFiles: app/video-scout.js\nDone when: tests pass${PAD}`;
const FIXTURE = [
  intent(1, 'start', 'lane-a', { brief: BRIEF_A, repo: 'AgentCommandCenter', role: 'builder' }),
  rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-a', pane_id: 'pane-1', to: 'working' }),
  intent(3, 'start', 'lane-b', { tier: 2, model: 'sonnet-5.5', effort: 'medium', brief: `Review the captions PR for missing tests and report back${PAD}` }),
  rec(4, { kind: 'state', task_id: 'video', lane_id: 'lane-b', pane_id: 'pane-2', to: 'needs_you' }),
  intent(5, 'send', 'lane-a', { pane_id: 'pane-1', brief: `Also cover the empty transcript case please${PAD}` }),
  rec(6, { kind: 'state', pane_id: 'pane-1', to: 'gone' }),
  intent(7, 'resume', 'lane-a', { pane_id: 'pane-1', tier: 3 }),
  rec(8, { kind: 'state', pane_id: 'pane-1', to: 'turn_ended' }), // the old pane's late report
  rec(9, { kind: 'state', task_id: 'video', lane_id: 'lane-a', pane_id: 'pane-3', to: 'working' }),
  rec(10, { kind: 'message', from: 'blue', text: 'how is it going?' }),
];

process.stdout.write('dispatch-log: the fixture is S76 records\n');
for (const r of FIXTURE) {
  const p = schemas.EventRecord.safeParse(r);
  assert(p.success, `record ${r.seq} (${r.kind}) fits the event record schema`);
}

process.stdout.write('dispatch-log: who started what, when, with which model, and why\n');
const log = L.buildDispatchLog(FIXTURE);
eq(log.rows.map((r) => [r.action, r.lane, r.at]), [['resume', 'lane-a', at(7)], ['start', 'lane-b', at(3)], ['start', 'lane-a', at(1)]], 'starts and resumes only, newest first');
eq([log.rows[2].model, log.rows[2].effort, log.rows[2].provider], ['opus-5.5', 'high', 'claude'], 'the model and effort');
eq(log.rows[2].why, 'Add SRT captions to Video Scout', "why: the brief's first line, heading mark removed");
eq(log.rows[1].why, 'Review the captions PR for missing tests and report back', 'a one-line brief');
eq(log.rows[0].why, 'no brief recorded', 'a resume with no brief says so');
eq(log.rows.map((r) => r.who), ['Blue\'s safe phrase (Tier 3)', 'Blue said "start" (Tier 2)', 'Mako (Tier 1, by itself)'], 'who: from the tier');
eq([log.rows[2].role, log.rows[2].repo], ['builder', 'AgentCommandCenter'], 'role and repo');
eq(log.rows.map((r) => r.now), ['working', 'needs you', 'pane gone'], "each row's latest state from its own pane; the old pane's late report doesn't move the resumed row");
eq(log.skipped, 0, 'nothing skipped');

process.stdout.write('dispatch-log: a resumed lane never binds back to the pane it left\n');
{
  // The resume names its old pane whenever this run started it (adapters.js); one that names none
  // left a pane from an earlier run, which can't report now, and is covered by the reused-id case below.
  for (const resumeExtra of [{ pane_id: 'old-p' }]) {
    const recs = [
      intent(1, 'start', 'lane-r'),
      rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-r', pane_id: 'old-p', to: 'working' }),
      intent(3, 'resume', 'lane-r', resumeExtra),
      rec(4, { kind: 'state', task_id: 'video', lane_id: 'lane-r', pane_id: 'old-p', to: 'gone' }), // lane-qualified, late
      rec(5, { kind: 'state', task_id: 'video', lane_id: 'lane-r', pane_id: 'new-p', to: 'working' }),
    ];
    const l = L.buildDispatchLog(recs);
    eq(l.rows.map((r) => [r.action, r.now]), [['resume', 'working'], ['start', 'working']],
      'start, old pane working, resume naming the old pane, old pane gone, new pane working: the resumed row shows the new pane\'s state');
  }  // After a Mako restart pane ids start again at pty0: the resume names no pane (adapters.js), and
  // its new pane gets the old id back. Its "starting" binds it, and the row follows it.
  const reused = L.buildDispatchLog([
    intent(1, 'start', 'lane-q'),
    rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-q', pane_id: 'pty3', to: 'starting' }),
    rec(3, { kind: 'state', task_id: 'video', lane_id: 'lane-q', pane_id: 'pty3', to: 'working' }),
    intent(4, 'resume', 'lane-q'),
    rec(5, { kind: 'state', task_id: 'video', lane_id: 'lane-q', pane_id: 'pty3', to: 'starting' }),
    rec(6, { kind: 'state', task_id: 'video', lane_id: 'lane-q', pane_id: 'pty3', to: 'working' }),
  ]);
  eq(reused.rows.map((r) => [r.action, r.now]), [['resume', 'working'], ['start', 'working']], 'a resume after a restart whose new pane reuses the old id: the resumed row shows working');
  // Even a named old pane id handed out again binds through its new "starting" record.
  const namedReused = L.buildDispatchLog([
    intent(1, 'start', 'lane-n'),
    rec(2, { kind: 'state', task_id: 'video', lane_id: 'lane-n', pane_id: 'pty1', to: 'working' }),
    intent(3, 'resume', 'lane-n', { pane_id: 'pty1' }),
    rec(4, { kind: 'state', task_id: 'video', lane_id: 'lane-n', pane_id: 'pty1', to: 'starting' }),
    rec(5, { kind: 'state', task_id: 'video', lane_id: 'lane-n', pane_id: 'pty1', to: 'needs_you' }),
  ]);
  eq(namedReused.rows[0].now, 'needs you', 'a new pane that reuses the named old id binds through "starting"');
}

process.stdout.write('dispatch-log: limits and bad records\n');
{
  const bad = L.buildDispatchLog([null, 7, { kind: 'intent', action: 'start' }, { kind: 'state', to: 'working' }, ...FIXTURE.slice(0, 2)]);
  eq([bad.rows.length, bad.skipped], [1, 4], 'records it can not read are counted');
  eq(L.buildDispatchLog('nope'), { rows: [], skipped: 0, more: 0 }, 'not a list: nothing, no throw');
  const many = [];
  for (let i = 0; i < L.MAX_ROWS + 5; i += 1) many.push({ v: 1, seq: i + 1, at: at(1), kind: 'intent', action: 'start', task_id: 't', lane_id: `l${i}`, provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1 });
  const capped = L.buildDispatchLog(many);
  eq([capped.rows.length, capped.more, capped.rows[0].lane], [L.MAX_ROWS, 5, `l${L.MAX_ROWS + 4}`], 'at most MAX_ROWS rows, the newest kept, the rest counted');
  eq(L.firstLine(`${'x'.repeat(300)}\nmore`).length, 160, 'a long first line is cut');
  eq(L.firstLine('\n\n  \nreal line'), 'real line', 'blank lines before the first are skipped');
}

process.stdout.write('dispatch-log: the list is text only\n');
{
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.className = ''; this._text = ''; }
    appendChild(c) { this.children.push(c); return c; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    set textContent(v) { this._text = String(v); }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(' '); }
  }
  const doc = { createElement: (t) => new Node(t), createDocumentFragment: () => new Node('#frag') };
  const evil = L.buildDispatchLog([intent(1, 'start', 'lane-x', { brief: '<img src=x onerror=alert(1)>' })]);
  const frag = L.renderRows(doc, evil);
  const li = frag.children[0];
  eq(li.tag, 'li', 'one row');
  assert(li.textContent.includes('Why: <img src=x onerror=alert(1)>'), 'markup in a brief is shown as text');
  assert(!Object.prototype.hasOwnProperty.call(li, 'innerHTML'), 'no innerHTML is ever set');
  eq(li.attrs['data-lane'], 'lane-x', 'the row names its lane');
  const empty = L.renderRows(doc, { rows: [], skipped: 2, more: 0 });
  eq(empty.children.map((c) => c.textContent), ['Nothing started yet.', "2 log records couldn't be read for this list."], 'an empty list says so, and names unread records');
  const fromRead = L.renderRows(doc, { rows: [], skipped: 0, more: 0 }, { ok: true, unreadable: 3, truncated: true });
  eq(fromRead.children.map((c) => c.textContent), [
    'Nothing started yet.',
    "3 event-log lines couldn't be parsed; a start on them is not listed.",
    'The event log is longer than one read: starts older than the read are not listed.',
  ], "the event-log read's unparsed lines and cut-off start are said, never dropped");
  eq(L.renderRows(doc, { rows: [], skipped: 0, more: 0 }, { ok: true, unreadable: 0, truncated: false }).children.length, 1, 'a clean read adds nothing');
}

process.stdout.write(`\ndispatch-log: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
