'use strict';
// Run: node app/renderer/session-resume-view.test.js
//
// S09: the Resume or Start fresh offer. Plain node with a small DOM stub (no jsdom), like
// agent-dom.test.js: textContent stores text and creates no child nodes, so a folder name with markup
// in it can only ever be text.

const view = require('./session-resume-view.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

class Stub {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this._text = ''; this.className = ''; this.title = ''; }
  appendChild(c) { this.children.push(c); return c; }
  set textContent(t) { this._text = String(t); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(' '); }
  set innerHTML(_) { throw new Error('innerHTML must not be used'); }
  setAttribute() {}
  all(tag) { return this.children.flatMap((c) => (c.tagName === tag ? [c] : []).concat(c.all(tag))); }
}
const doc = { createElement: (t) => new Stub(t) };
const LABELS = { builder: 'Builder', reviewer: 'Reviewer' };
const roleLabel = (r) => LABELS[r] || r;
const row = (o) => Object.assign({
  sessionId: 'aaaaaaaa-1111-4111-8111-111111111111', role: 'builder', worktree: 'D:\\Workspace\\repo-fix',
  startedAt: '2026-10-27T09:00:00.000Z', stoppedAt: '2026-10-27T10:05:00.000Z', stopReason: 'mako-closed',
  worktreeMissing: false, mayBeExpired: false,
}, o);

// describeRow
{
  const t = view.describeRow(row(), roleLabel, 'America/New_York');
  assert(t.label === 'Builder · repo-fix' && t.detail === 'Mako closed 2026-10-27 06:05' && t.title === 'D:\\Workspace\\repo-fix' && t.warnings.length === 0,
    'a builder row reads "Builder · <folder>", when Mako closed, and the full path as its tooltip');
  // Local time, never UTC (worker D item 3e): a fixed zone each, so the test is the same on every PC.
  assert(view.localTime('2026-10-27T10:05:00.000Z', 'UTC') === '2026-10-27 10:05'
    && view.localTime('2026-10-27T10:05:00.000Z', 'Asia/Tokyo') === '2026-10-27 19:05'
    && view.localTime('2026-12-31T23:30:00.000Z', 'America/Los_Angeles') === '2026-12-31 15:30'
    && view.localTime('2027-01-01T02:30:00.000Z', 'America/New_York') === '2026-12-31 21:30'
    && view.localTime('2026-10-27T04:30:00.000Z', 'America/New_York') === '2026-10-27 00:30',
  'the stop time is shown in the given zone, the date included');
  {
    const d = view.describeRow(row(), roleLabel).detail;
    const at = new Date('2026-10-27T10:05:00.000Z');
    const pad = (n) => String(n).padStart(2, '0');
    const own = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
    assert(!/UTC/.test(d) && d === `Mako closed ${own}`, `with no zone given, the PC's own clock is used (got ${JSON.stringify(d)})`);
  }
  assert(view.describeRow(row({ stoppedAt: 'not a time' }), roleLabel).detail === 'Mako closed unknown time'
    && view.describeRow(row({ stoppedAt: undefined }), roleLabel).detail === 'Mako closed unknown time',
  'a stop time that is not a time reads "unknown time"');
  assert(view.describeRow(row({ role: null, stopReason: 'unknown' }), roleLabel).label === 'Claude · repo-fix'
    && view.describeRow(row({ stopReason: 'unknown' }), roleLabel).detail.startsWith('Mako stopped unexpectedly'),
  'a bare claude pane reads "Claude", and a crash says so');
  assert(/can't be found/.test(view.describeRow(row({ worktreeMissing: true }), roleLabel).warnings[0]), 'a missing folder warns');
  assert(/cleanupPeriodDays/.test(view.describeRow(row({ mayBeExpired: true }), roleLabel).warnings[0]), 'an old session warns about cleanupPeriodDays');
  assert(view.folderName('C:/a/b/') === 'b' && view.folderName('') === 'unknown folder', 'folder names from either slash, trailing or not');
}

// create / render / choices
async function testChoices() {
  const host = new Stub('div');
  const calls = [];
  const v = view.create({
    document: doc, host, roleLabel,
    onResume: (r) => { calls.push(['resume', r.sessionId]); return r.role !== 'reviewer'; },
    onFresh: (r) => { calls.push(['fresh', r.sessionId]); return r.sessionId !== 'keep'; },
    onDismiss: (r) => calls.push(['dismiss', r.sessionId]),
  });
  v.render([]);
  assert(host.className === 'resume-host hidden' && host.children.length === 0, 'no rows: the host stays hidden and empty');

  const A = row({ sessionId: 'a', worktree: 'D:\\w\\<img src=x onerror=alert(1)>' });
  const B = row({ sessionId: 'b', role: 'reviewer' });
  const C = row({ sessionId: 'c', worktreeMissing: true });
  v.render([A, B, C]);
  assert(host.className === 'resume-host' && /3 Claude panes were open/.test(host.textContent), 'three rows show with a heading');
  assert(host.all('IMG').length === 0 && host.textContent.indexOf('<img src=x onerror=alert(1)>') !== -1, 'a markup folder name stays text');
  const buttons = host.all('BUTTON').map((b) => b.textContent);
  assert(buttons.join('|') === 'Not now|Resume|Start fresh|Resume|Start fresh|Dismiss', 'Resume and Start fresh per row; a missing folder offers only Dismiss');
  assert(host.all('BUTTON').every((b) => b.type === 'button' && typeof b.onclick === 'function'), 'every button is a plain button with a click handler');

  const btn = (text, i) => host.all('BUTTON').filter((b) => b.textContent === text)[i || 0];
  await btn('Resume', 1).onclick();
  assert(calls.pop().join() === 'resume,b' && v.rows().length === 3, 'when Resume is declined (returns false) the row stays');
  await btn('Resume', 0).onclick();
  assert(calls.pop().join() === 'resume,a' && v.rows().map((r) => r.sessionId).join() === 'b,c', 'Resume reports the row and removes it');
  await btn('Start fresh').onclick();
  assert(calls.pop().join() === 'fresh,b' && v.rows().map((r) => r.sessionId).join() === 'c', 'Start fresh reports the row and removes it');
  assert(/One Claude pane was open/.test(host.textContent), 'the heading follows the count');
  btn('Dismiss').onclick();
  assert(calls.pop().join() === 'dismiss,c' && host.className === 'resume-host hidden', 'Dismiss removes the last row and hides the offer');

  // S74: the projects drive came back. Rows still on offer follow main's new answer; none is added.
  v.render([row({ sessionId: 'd', worktreeMissing: true }), row({ sessionId: 'e' })]);
  v.recheck([row({ sessionId: 'd' }), row({ sessionId: 'dealt-with' })]);
  assert(v.rows().map((r) => r.sessionId).join() === 'd,e' && host.all('BUTTON').filter((b) => b.textContent === 'Resume').length === 2, 'a row whose folder is back offers Resume again, and no other row appears');
  v.recheck([row({ sessionId: 'e', worktreeMissing: true })]);
  v.recheck(null);
  assert(v.rows().length === 2 && host.all('BUTTON').map((b) => b.textContent).join('|') === 'Not now|Resume|Start fresh|Dismiss', 'a row whose folder went offers only Dismiss; no answer changes nothing');

  v.render([row({ sessionId: 'keep' })]);
  await btn('Start fresh').onclick();
  assert(calls.pop().join() === 'fresh,keep' && v.rows().length === 1, 'when Start fresh is declined (returns false) the row stays');

  v.render([A, B]);
  calls.length = 0;
  btn('Not now').onclick();
  assert(calls.map((c) => c.join()).join('|') === 'dismiss,a|dismiss,b' && v.rows().length === 0 && host.className === 'resume-host hidden',
    'Not now dismisses every row and hides the offer');
}

(async () => {
  await testChoices();
  const host = new Stub('div');
  const offered = row();
  let answer;
  let attempts = 0;
  const v = view.create({
    document: doc, host, roleLabel,
    onResume: () => { attempts++; return new Promise((resolve) => { answer = resolve; }); },
    onFresh: async () => true,
    onDismiss: () => {},
  });
  v.render([offered]);
  const btn = (label) => host.all('BUTTON').find((b) => b.textContent === label);
  const resume = btn('Resume');
  const pending = resume.onclick();
  assert(btn('Resume')?.disabled && btn('Start fresh')?.disabled, 'both launch actions wait for main');
  assert(v.rows()[0] === offered, 'the row stays while main considers the launch');
  await resume.onclick();
  assert(attempts === 1, 'a repeated click does not start another pane while main is answering');
  answer(false);
  await pending;
  assert(v.rows()[0] === offered && btn('Resume').disabled !== true, 'a refusal keeps Resume available');
  assert(host.textContent.includes('Could not start this pane'), 'the row shows the launch refusal');
  if (btn('Start fresh')) await btn('Start fresh').onclick();
  assert(v.rows().length === 0, 'Start fresh can replace a refused Resume in the same run');

  // A launch that throws: the error goes to onLaunchError, the row stays with its buttons back on,
  // and the warning shows.
  {
    const throwHost = new Stub('div');
    const thrown = row({ sessionId: 'throws' });
    const errors = [];
    const tv = view.create({
      document: doc, host: throwHost, roleLabel,
      onResume: () => { throw new Error('fixture launch failure'); },
      onFresh: async () => true,
      onDismiss: () => {},
      onLaunchError: (err) => errors.push(err),
    });
    tv.render([thrown]);
    const tbtn = (label) => throwHost.all('BUTTON').find((b) => b.textContent === label);
    await tbtn('Resume').onclick();
    assert(errors.length === 1 && errors[0] && errors[0].message === 'fixture launch failure',
      'a throwing launch reports its error to onLaunchError once');
    assert(tv.rows()[0] === thrown && tbtn('Resume').disabled !== true && tbtn('Start fresh').disabled !== true,
      'after a throwing launch the row stays and its buttons work again');
    assert(throwHost.textContent.includes('Could not start this pane'), 'a throwing launch shows the warning on the row');
  }

  // "Not now" while a launch is pending does nothing, and Start fresh can't start a second pane.
  {
    const waitHost = new Stub('div');
    const waiting = row({ sessionId: 'waiting' });
    let finish;
    const dismissed = [];
    const launches = [];
    const wv = view.create({
      document: doc, host: waitHost, roleLabel,
      onResume: (r) => { launches.push('resume:' + r.sessionId); return new Promise((resolve) => { finish = resolve; }); },
      onFresh: async (r) => { launches.push('fresh:' + r.sessionId); return true; },
      onDismiss: (r) => { dismissed.push(r); },
    });
    wv.render([waiting]);
    const wbtn = (label) => waitHost.all('BUTTON').find((b) => b.textContent === label);
    const resuming = wbtn('Resume').onclick();
    assert(wbtn('Not now').disabled === true, '"Not now" is disabled while a launch is pending');
    wbtn('Not now').onclick();
    assert(dismissed.length === 0 && wv.rows().length === 1 && wv.rows()[0] === waiting,
      '"Not now" does nothing while a launch is pending');
    await wbtn('Start fresh').onclick();
    assert(launches.join() === 'resume:waiting', 'Start fresh does not start a second pane while Resume is pending');
    finish(true);
    await resuming;
    assert(wv.rows().length === 0, 'the pending Resume still completes');
  }

  // The first screen's "N panes to resume" button follows the offer: its count after every change,
  // with a row whose folder is gone not counted (it can only be dismissed).
  {
    assert(view.countLabel(1) === '1 pane to resume' && view.countLabel(3) === '3 panes to resume', 'the button reads "1 pane to resume" or "N panes to resume"');
    assert(view.resumableCount(null) === 0 && view.resumableCount([row({ worktreeMissing: true })]) === 0, 'nothing resumable counts zero');
    const countHost = new Stub('div');
    const counts = [];
    const cv = view.create({
      document: doc, host: countHost, roleLabel,
      onResume: async () => true, onFresh: async () => true, onDismiss: () => {},
      onCount: (n) => counts.push(n),
    });
    cv.render([row({ sessionId: 'c1' }), row({ sessionId: 'c2' }), row({ sessionId: 'gone', worktreeMissing: true })]);
    assert(counts[counts.length - 1] === 2, 'two resumable rows and one with no folder count 2');
    const cbtn = (label) => countHost.all('BUTTON').find((b) => b.textContent === label);
    await cbtn('Resume').onclick();
    assert(counts[counts.length - 1] === 1, 'after one Resume the count is 1');
    cbtn('Not now').onclick();
    assert(counts[counts.length - 1] === 0, '"Not now" clears the count to 0');
    const failHost = new Stub('div');
    const fv = view.create({
      document: doc, host: failHost, roleLabel,
      onResume: async () => false, onFresh: async () => true, onDismiss: () => {},
      onCount: (n) => counts.push(n),
    });
    fv.render([row({ sessionId: 'f1' })]);
    await failHost.all('BUTTON').find((b) => b.textContent === 'Resume').onclick();
    assert(counts[counts.length - 1] === 1, 'a Resume that fails to start keeps the row counted');
  }

  process.stdout.write(`\nsession-resume-view: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
})().catch((err) => { console.error(err); process.exitCode = 1; });
