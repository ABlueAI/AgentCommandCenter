'use strict';
// Run: node app/pane-ends.test.js
// Plain Node.js. The wait of issue #1256 on its own, with stand-in panes and timers. The running app is
// pane-ends-app-integration.test.js.

const { createPaneEnds, LIMIT_MS, WINDOWS_KILL_AFTER_MS } = require('./pane-ends');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

function world(platform) {
  const w = { logs: [], timers: [], quits: 0, now: 0 };
  w.ends = createPaneEnds({
    platform, log: (line, kind) => w.logs.push({ line, kind }),
    setTimeout: (fn, ms) => { const t = { fn, at: w.now + ms }; w.timers.push(t); return t; },
    clearTimeout: (t) => { w.timers = w.timers.filter((x) => x !== t); },
  });
  w.pane = (kill) => {
    const p = { pid: 100 + (w.count = (w.count || 0) + 1), kills: 0, onExit: (fn) => { p.end = fn; }, kill: () => { p.kills += 1; if (kill) kill(p); } };
    return w.ends.start(() => p);
  };
  // One will-quit: true when it was held.
  w.quit = () => { let held = false; w.ends.hold({ preventDefault: () => { held = true; } }, () => { w.quits += 1; }); return held; };
  w.pass = (ms) => {
    w.now += ms;
    for (const t of w.timers.filter((x) => x.at <= w.now)) { if (w.timers.includes(t)) { w.timers = w.timers.filter((x) => x !== t); t.fn(); } }
  };
  return w;
}

{
  const w = world('win32');
  assert(!w.quit(), 'no pane was opened: the quit is not held');
  const v = world('win32');
  v.pane().end();
  assert(!v.quit() && v.timers.length === 0, 'every pane has already ended: the quit is not held');
}
{
  const w = world('win32');
  const a = w.pane(), b = w.pane();
  assert(w.quit(), 'panes whose end is still to come hold the quit');
  assert(a.kills === 0 && b.kills === 0, 'Windows: no pane is ended a second time at once (taskkill already did)');
  a.end();
  w.pass(0);
  assert(w.quits === 0, 'one end of two is not enough');
  assert(w.quit() && w.quits === 0, 'a second quit while waiting is held too');
  b.end();
  assert(w.quits === 0, "the quit doesn't go on inside the pane's own end");
  w.pass(0);
  assert(w.quits === 1, 'the last end lets the quit go on, once');
  assert(!w.quit(), 'the quit it asked for goes through');
  w.pass(LIMIT_MS);
  assert(w.quits === 1 && w.logs.length === 0 && a.kills + b.kills === 0, 'and nothing comes later: no log line, no kill, no second quit');
}
{
  const w = world('win32');
  const a = w.pane(), b = w.pane(() => { throw Object.assign(new Error('x'), { code: 'EPERM' }); }), c = w.pane();
  w.quit();
  a.end();
  w.pass(WINDOWS_KILL_AFTER_MS);
  assert(a.kills === 0 && b.kills === 1 && c.kills === 1, 'Windows: only the panes still running after 2 seconds are ended, and one that refuses stops no other');
  assert(w.logs.length === 1 && w.logs[0].kind === 'error' && w.logs[0].line.includes('EPERM') && w.logs[0].line.includes('102'), 'the refusal is logged with its code and process');
  w.pass(LIMIT_MS - WINDOWS_KILL_AFTER_MS);
  w.pass(0);
  assert(w.quits === 1 && w.logs[1].kind === 'error' && w.logs[1].line.includes('2 pane(s)') && w.logs[1].line.includes('102, 103'), 'after 4 seconds Mako closes anyway and says which never answered');
  assert(!w.quit(), 'and is not held again');
  b.end(); c.end();
  w.pass(LIMIT_MS);
  assert(w.quits === 1, 'an end that comes after that changes nothing');
}
{
  const w = world('linux');
  const a = w.pane();
  w.quit();
  assert(a.kills === 1, 'elsewhere the panes are ended at once (no taskkill ran there)');
}
for (const [platform, after] of [['linux', 0], ['win32', WINDOWS_KILL_AFTER_MS]]) {
  const w = world(platform);
  w.pane((p) => p.end()); w.pane((p) => p.end());
  w.quit();
  w.pass(after);
  w.pass(0);
  assert(w.quits === 1 && w.logs.length === 0 && w.timers.length === 0, `${platform}: panes that end when told to let the quit go on at once, without a complaint`);
}

for (const platform of ['linux', 'win32']) {
  for (const open of [1, 0]) {
    const w = world(platform);
    if (open) w.pane();
    w.quit();
    let spawned = false, code = null;
    try { w.ends.start(() => { spawned = true; }); } catch (e) { code = e.code; }
    assert(!spawned && code === 'mako-closing', `${platform}: with ${open} pane(s) open, no new pane starts once Mako is closing`);
  }
}

process.stdout.write(`\npane-ends: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
