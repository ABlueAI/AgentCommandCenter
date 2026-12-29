'use strict';
// Run: node app/session-hard-task.test.js
//
// Resume and Start fresh keep "Hard task". The New agent window's "Hard task" box starts a Claude
// pane on opus at xhigh effort, but session memory recorded only the role and folder, so Resume and
// Start fresh started it again on the defaults (worker F's queue item 3, Mako main 2026-12-25; read
// against `main` 60eff540: app/session-memory.js recordStart, app/session-resume.js offerView,
// app/renderer/app.js the Resume view's launch). Now the record keeps the model and effort, the
// offer hands them back, and both buttons pass them again; main checks them as for any launch.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createSessionMemoryStore, REASON, MODELS, EFFORTS, STOP_REASON } = require('./session-memory');
const { offerView } = require('./session-resume');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function section(t) { process.stdout.write('\n' + t + '\n'); }

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-hard-task-'));
let n = 0;
function freshDir() { const d = path.join(ROOT, 'u' + (++n)); fs.mkdirSync(d); return d; }
const id = () => crypto.randomUUID();
const WT = 'D:\\Workspace\\repo-wt';
// Line endings are normalised so the wiring checks hold on a Windows checkout (CRLF) too.
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8').replace(/\r\n/g, '\n');

section('the record keeps the model and effort, and they survive a restart');
{
  const dir = freshDir();
  const s1 = createSessionMemoryStore({ userDataDir: dir });
  const hard = id(), plain = id();
  assert(s1.recordStart({ sessionId: hard, paneId: 'p1', role: 'builder', cli: 'claude', worktree: WT, model: 'opus', effort: 'xhigh' }).ok,
    'a "Hard task" pane is recorded');
  assert(s1.recordStart({ sessionId: plain, paneId: 'p2', role: 'builder', cli: 'claude', worktree: WT }).ok,
    'a pane on the defaults is recorded');
  const recs = createSessionMemoryStore({ userDataDir: dir }).list().records;
  const h = recs.find((r) => r.sessionId === hard);
  const p = recs.find((r) => r.sessionId === plain);
  assert(h.model === 'opus' && h.effort === 'xhigh', 'a new store reads opus and xhigh back (got ' + JSON.stringify([h.model, h.effort]) + ')');
  assert(p.model === null && p.effort === null, 'a pane on the defaults records none (null, null)');
}

section('a model or effort main would refuse is refused, never stored or dropped');
{
  const s = createSessionMemoryStore({ userDataDir: freshDir() });
  for (const bad of ['', 'Opus', 'claude-opus-5-5', 'opus --x', 42, {}]) {
    assert(s.recordStart({ sessionId: id(), role: 'builder', cli: 'claude', worktree: WT, model: bad }).reason === REASON.BAD_MODEL,
      'model ' + JSON.stringify(bad) + ' is refused');
  }
  for (const bad of ['', 'XHIGH', 'ultra', 3]) {
    assert(s.recordStart({ sessionId: id(), role: 'builder', cli: 'claude', worktree: WT, effort: bad }).reason === REASON.BAD_EFFORT,
      'effort ' + JSON.stringify(bad) + ' is refused');
  }
  assert(s.list().records.length === 0, 'nothing was written for a refused start');
}

section('an older file with neither field still reads; a stored value outside the list does not');
{
  const dir = freshDir();
  const base = { sessionId: id(), paneId: 'p1', role: 'builder', cli: 'claude', worktree: WT,
    startedAt: '2026-12-20T10:00:00.000Z', stoppedAt: null, stopReason: null };
  fs.writeFileSync(path.join(dir, 'session-memory.json'), JSON.stringify({ version: 1, records: [base] }));
  const old = createSessionMemoryStore({ userDataDir: dir }).list();
  assert(old.ok && old.records.length === 1, 'a record from before this change (no model or effort) is valid');
  for (const [label, extra] of [['model', { model: 'gpt' }], ['effort', { effort: 'huge' }]]) {
    const d = freshDir();
    fs.writeFileSync(path.join(d, 'session-memory.json'), JSON.stringify({ version: 1, records: [{ ...base, ...extra }] }));
    assert(createSessionMemoryStore({ userDataDir: d }).list().reason === REASON.INVALID, 'a stored ' + label + ' outside the list makes the file invalid (refused, never repaired)');
  }
}

section('the offer hands them back for Resume and Start fresh');
{
  const dir = freshDir();
  const s = createSessionMemoryStore({ userDataDir: dir });
  const hard = id(), plain = id();
  s.recordStart({ sessionId: hard, paneId: 'p1', role: 'builder', cli: 'claude', worktree: WT, model: 'opus', effort: 'xhigh' });
  s.recordStart({ sessionId: plain, paneId: 'p2', role: 'builder', cli: 'claude', worktree: WT });
  assert(s.closeOpen(STOP_REASON.MAKO_CLOSED).ok, 'Mako closes with both panes open');
  const offer = createSessionMemoryStore({ userDataDir: dir }).resumeOffer();
  const rows = offerView(offer.records, { exists: () => true });
  const h = rows.find((r) => r.sessionId === hard);
  const p = rows.find((r) => r.sessionId === plain);
  assert(h && h.model === 'opus' && h.effort === 'xhigh', 'the "Hard task" row carries opus and xhigh');
  assert(p && p.model === null && p.effort === null, 'the default row carries none');
  const older = offerView([{ sessionId: id(), role: 'builder', cli: 'claude', worktree: WT, startedAt: '2026-12-20T10:00:00.000Z',
    stoppedAt: '2026-12-20T11:00:00.000Z', stopReason: 'mako-closed' }], { exists: () => true })[0];
  assert(older.model === null && older.effort === null, 'an older record\'s row carries none, so it starts on the defaults as before');
}

section('the lists match what main\'s pty-start accepts');
{
  const main = read('main.js');
  const set = (name) => {
    const m = main.match(new RegExp('const ' + name + ' = new Set\\(\\[([^\\]]*)\\]\\)'));
    return m ? m[1].split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean) : null;
  };
  assert(JSON.stringify(set('VALID_MODELS')) === JSON.stringify(MODELS), 'session memory\'s models are main\'s VALID_MODELS');
  assert(JSON.stringify(set('VALID_EFFORTS')) === JSON.stringify(EFFORTS), 'session memory\'s efforts are main\'s VALID_EFFORTS');
}

section('wiring: main records them, the Resume view passes them again');
{
  const main = read('main.js');
  const rec = main.match(/sessionMemory\(\)\.recordStart\(\{([\s\S]*?)\}\)\)/);
  assert(rec && /model: opts\.model, effort: opts\.effort/.test(rec[1]), 'pty-start records the launch\'s model and effort with the session');
  const refusal = main.indexOf('function ptyLaunchInputRefusal');
  assert(refusal > 0 && /invalid-launch-model[\s\S]*invalid-launch-effort/.test(main.slice(refusal, refusal + 1500)),
    'pty-start still refuses a model or effort outside its lists before anything is recorded');
  const app = read('renderer/app.js');
  const launch = app.match(/async function launch\(row, resume\) \{([\s\S]*?)\n  \}\n/);
  assert(launch && /openInAppTerminal\(\{[\s\S]*model: row\.model \|\| undefined, effort: row\.effort \|\| undefined/.test(launch[1]),
    'Resume and Start fresh (one launch) pass the row\'s model and effort to the pane');
  assert(launch && !/hardTask/.test(launch[1]), 'they come from main\'s record, not from the New agent window\'s box as it is now');
}

fs.rmSync(ROOT, { recursive: true, force: true });
process.stdout.write('\nsession-hard-task: ' + passed + ' passed, ' + failed + ' failed\n');
process.exit(failed ? 1 : 0);
