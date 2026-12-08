'use strict';
// Run: node app/renderer/auto-mode-switch.test.js
// #510: after launch, Mako presses Shift+Tab until a High pane's status line shows auto (Medium:
// accept edits), with the env scrub still on. The screens are real ones from Claude Code 2.1.339
// with the scrub on (test-fixtures/claude-code-2.1.339-mode-screens.json); a fake Claude Code
// cycles them on each Shift+Tab, on a fake clock.

const path = require('path');
const S = require('./auto-mode-switch');
const SCREENS = require(path.join(__dirname, '..', 'test-fixtures', 'claude-code-2.1.339-mode-screens.json'));

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
function eq(actual, expected, label) {
  assert(actual === expected, `${label} (got ${JSON.stringify(actual)})`);
}

// ---- A fake clock with ordered timers ---------------------------------------------------------
function fakeClock() {
  let t = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout: (fn, ms) => { seq += 1; timers.set(seq, { at: t + ms, fn }); return seq; },
    clearTimeout: (h) => { timers.delete(h); },
    pending: () => timers.size,
    // Run timers in time order until `ms` has passed or nothing is pending.
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [h, v] of timers) if (v.at <= end && (!next || v.at < next[1].at)) next = [h, v];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
      }
      t = end;
    },
  };
}

// ---- A fake Claude Code pane ------------------------------------------------------------------
// `cycle` lists the screens Shift+Tab steps through, starting at `cycle[0]`. `bootPolls` screens
// of `boot` come first (no status line yet). `lagMs` delays a press's effect.
function fakePane(clock, opts) {
  const o = Object.assign({ cycle: ['manual', 'acceptEdits', 'plan', 'auto'], boot: null, bootMs: 0, lagMs: 0, ignorePresses: false }, opts);
  let index = 0;
  let overlay = null;
  const writes = [];
  const pendingPresses = [];
  return {
    writes,
    get mode() { return o.cycle[index]; },
    setOverlay(name) { overlay = name; },
    readRows() {
      while (pendingPresses.length && pendingPresses[0] <= clock.now()) { pendingPresses.shift(); index = (index + 1) % o.cycle.length; }
      if (clock.now() < o.bootMs) return o.boot ? SCREENS[o.boot] : [];
      if (overlay) return Array.isArray(overlay) ? overlay : SCREENS[overlay];
      return SCREENS[o.cycle[index]];
    },
    write(data) {
      writes.push(data);
      if (!o.ignorePresses && data === S.SHIFT_TAB) pendingPresses.push(clock.now() + o.lagMs);
      return true;
    },
  };
}

function run(target, paneOpts, extra) {
  const clock = fakeClock();
  const pane = fakePane(clock, paneOpts);
  let result = null;
  const sw = S.createModeSwitch(Object.assign({
    target,
    readRows: () => pane.readRows(),
    write: (d) => pane.write(d),
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, now: clock.now,
  }, extra || {}));
  sw.start().then((r) => { result = r; });
  return { clock, pane, sw, result: () => result };
}
const flush = () => new Promise((r) => setImmediate(r));

(async () => {
  process.stdout.write('\nreadMode: the status line on real 2.1.339 screens\n');
  eq(S.readMode(SCREENS.manual), 'default', '"⏸ manual mode on · ? for shortcuts" is the default mode');
  eq(S.readMode(SCREENS.acceptEdits), 'acceptEdits', '"⏵⏵ accept edits on" is accept edits');
  eq(S.readMode(SCREENS.plan), 'plan', '"⏸ plan mode on" is plan');
  eq(S.readMode(SCREENS.auto), 'auto', '"⏵⏵ auto mode on" is auto (its long explanation above the box is not the status line)');
  eq(S.readMode(SCREENS.manualAgain), 'default', 'one more press from auto is manual again');
  eq(S.readMode(SCREENS.permission), null, 'a permission dialog ("Do you want to proceed?") is no status line');
  eq(S.readMode(SCREENS.trust), null, 'the folder-trust dialog is no status line');
  eq(S.readMode([]), null, 'a blank screen is no status line');
  eq(S.readMode(null), null, 'no rows is no status line');
  // Text that looks like the status line but sits above the input box (agent output) doesn't count.
  const spoof = SCREENS.manual.slice();
  const box = spoof.findIndex((r) => /^❯ /.test(r));
  spoof.splice(box - 1, 0, '  ⏵⏵ auto mode on (shift+tab to cycle)');
  eq(S.readMode(spoof), 'default', 'a status-like line in the conversation is ignored; the real one still reads manual');
  const noRule = SCREENS.auto.filter((r) => !/^─+$/.test(r.trim()));
  eq(S.readMode(noRule), null, 'with no input-box rule on screen, nothing is read (fails closed)');
  const mid = SCREENS.manual.map((r) => r.replace('⏸ manual mode on', 'note: ⏵⏵ auto mode on'));
  eq(S.readMode(mid), null, 'the indicator must start the row; one mid-row is not a status line');
  const tooMany = SCREENS.manual.concat(['a', 'b', 'c', 'd']);
  eq(S.readMode(tooMany), null, 'more rows below the rule than a status area has: not read');

  process.stdout.write('\nHigh: manual -> auto in three presses, then stop\n');
  {
    const r = run('auto', {});
    r.clock.advance(20000); await flush();
    const res = r.result();
    assert(res && res.ok === true, 'the switch succeeds');
    eq(res && res.presses, 3, 'three Shift+Tab presses (manual, accept edits, plan, auto)');
    eq(res && res.mode, 'auto', 'the status line reads auto');
    eq(r.pane.mode, 'auto', 'the fake Claude Code is in auto');
    assert(r.pane.writes.every((w) => w === '\x1b[Z'), 'every key sent is Shift+Tab (ESC [ Z) and nothing else');
    eq(r.pane.writes.length, 3, 'no key after auto showed');
    eq(r.clock.pending(), 0, 'no timer left running');
    r.clock.advance(60000);
    eq(r.pane.writes.length, 3, 'still three presses a minute later');
  }

  process.stdout.write('\nMedium: manual -> accept edits in one press\n');
  {
    const r = run('acceptEdits', {});
    r.clock.advance(20000); await flush();
    const res = r.result();
    assert(res && res.ok && res.presses === 1 && res.mode === 'acceptEdits', `one press to accept edits (got ${JSON.stringify(res)})`);
  }

  process.stdout.write('\nalready in the mode: no key at all\n');
  {
    const r = run('auto', { cycle: ['auto', 'manualAgain'] });
    r.clock.advance(5000); await flush();
    assert(r.result() && r.result().ok && r.result().presses === 0, 'ok with zero presses');
    eq(r.pane.writes.length, 0, 'nothing was written');
  }

  process.stdout.write('\nnever before Claude Code is ready\n');
  {
    const r = run('auto', { boot: 'trust', bootMs: 8000 });
    r.clock.advance(7900);
    eq(r.pane.writes.length, 0, 'no key while the trust dialog is on screen');
    r.clock.advance(20000); await flush();
    assert(r.result() && r.result().ok && r.result().presses === 3, 'once the status line shows and holds, it switches as usual');
  }
  {
    const r = run('auto', { boot: null, bootMs: 1e9 });
    r.clock.advance(S.LIMITS.READY_TIMEOUT_MS + 1000); await flush();
    const res = r.result();
    assert(res && !res.ok && res.reason === S.REASON.STATUS_NOT_SEEN, `no status line within ${S.LIMITS.READY_TIMEOUT_MS / 1000} s: refused (STATUS_NOT_SEEN)`);
    eq(r.pane.writes.length, 0, 'and no key was ever sent');
    eq(res && res.mode, null, 'the result says no mode was seen');
  }

  process.stdout.write('\nnever inside a dialog\n');
  {
    // A permission dialog is up from the start (an opening prompt asked for a tool): no press, then refused.
    const r = run('auto', {});
    r.pane.setOverlay('permission');
    r.clock.advance(S.LIMITS.READY_TIMEOUT_MS + 1000); await flush();
    eq(r.pane.writes.length, 0, 'no Shift+Tab while a permission dialog is on screen');
    assert(r.result() && r.result().reason === S.REASON.STATUS_NOT_SEEN, 'refused visibly when it never goes away');
  }
  {
    // The dialog opens between two presses: no more keys, and the switch reports the lost status line.
    const r = run('auto', {});
    r.clock.advance(1500);
    const before = r.pane.writes.length;
    assert(before >= 1, `the first press went in (${before})`);
    r.pane.setOverlay('permission');
    r.clock.advance(20000); await flush();
    const res = r.result();
    eq(r.pane.writes.length, before, 'no key once the dialog is up');
    assert(res && !res.ok && res.reason === S.REASON.STATUS_LOST, 'refused: the status line went away (STATUS_LOST)');
  }

  process.stdout.write('\nbounded and visible when auto never appears\n');
  {
    const r = run('auto', { cycle: ['manual', 'acceptEdits', 'plan'] });
    r.clock.advance(30000); await flush();
    const res = r.result();
    assert(res && !res.ok && res.reason === S.REASON.NOT_IN_CYCLE, 'a cycle without auto: refused (NOT_IN_CYCLE)');
    eq(res && res.presses, 3, 'after one full cycle (3 presses)');
    eq(r.pane.mode, 'manual', 'and the pane is back in the mode it started in');
  }
  {
    const r = run('auto', { ignorePresses: true });
    r.clock.advance(30000); await flush();
    const res = r.result();
    assert(res && !res.ok && res.reason === S.REASON.NO_CHANGE, 'Shift+Tab does nothing: refused (NO_CHANGE)');
    eq(r.pane.writes.length, 2, 'after one retry (2 presses)');
  }
  {
    // A cycle that never returns to its start and never shows auto: stops at MAX_PRESSES.
    const r = run('auto', { cycle: ['manual', 'acceptEdits', 'plan', 'acceptEdits', 'plan', 'acceptEdits', 'plan', 'acceptEdits', 'plan'] });
    r.clock.advance(60000); await flush();
    const res = r.result();
    assert(res && !res.ok && res.reason === S.REASON.MAX_PRESSES, 'refused at the press limit (MAX_PRESSES)');
    eq(r.pane.writes.length, S.LIMITS.MAX_PRESSES, `never more than ${S.LIMITS.MAX_PRESSES} presses`);
  }
  {
    const r = run('auto', { lagMs: 1200 });
    r.clock.advance(30000); await flush();
    assert(r.result() && r.result().ok && r.result().presses === 3, 'a slow repaint (1.2 s per press) still takes exactly three presses');
  }

  process.stdout.write('\nwrites, cancel and bad input\n');
  {
    const r = run('auto', {}, { write: () => false });
    r.clock.advance(5000); await flush();
    assert(r.result() && r.result().reason === S.REASON.WRITE_FAILED, 'a refused write ends the switch (WRITE_FAILED)');
  }
  {
    const r = run('auto', {});
    r.clock.advance(1500);
    const before = r.pane.writes.length;
    r.sw.cancel();
    r.clock.advance(30000); await flush();
    assert(r.result() && r.result().reason === S.REASON.CANCELLED, 'cancel (pane closed or exited) ends it as CANCELLED');
    eq(r.pane.writes.length, before, 'no key after cancel');
    eq(r.clock.pending(), 0, 'no timer left after cancel');
  }
  for (const target of ['plan', 'default', 'bypassPermissions', 'dontAsk', undefined, null, 'AUTO']) {
    const r = run(target, {});
    r.clock.advance(20000); await flush();
    assert(r.result() && r.result().reason === S.REASON.BAD_TARGET && r.pane.writes.length === 0, `target ${JSON.stringify(target)}: refused, no key`);
  }
  {
    const r = run('auto', {});
    const again = r.sw.start();
    r.clock.advance(20000); await flush();
    eq(r.pane.writes.length, 3, 'a second start() does not start a second loop');
    assert(again instanceof Promise, 'and returns the same result promise');
  }

  process.stdout.write('\nthe Logs line\n');
  {
    const ok = S.resultLine('Builder · lane-a', { ok: true, target: 'auto', mode: 'auto', presses: 3, reason: null });
    assert(/^\[authority\] Builder · lane-a: switched to auto mode after launch \(3 Shift\+Tab presses; env scrub still on\)\n$/.test(ok), 'success names the pane, the mode, the presses and the scrub');
    const bad = S.resultLine('Builder · lane-a', { ok: false, target: 'auto', mode: 'default', presses: 0, reason: S.REASON.STATUS_NOT_SEEN });
    assert(/could NOT switch to auto mode: Claude Code's status line never appeared/.test(bad) && /last showed manual mode/.test(bad) && /press Shift\+Tab/.test(bad) && /#510/.test(bad),
      'a refusal says why, the mode it is in, what Blue can do, and the issue');
    for (const reason of Object.values(S.REASON)) assert(typeof S.REASON_TEXT[reason] === 'string', `${reason} has plain words`);
  }

  process.stdout.write('\nxtermRows reads the visible screen\n');
  {
    const lines = ['top', 'middle', '  ⏸ manual mode on'];
    const term = { rows: 3, buffer: { active: { viewportY: 10, getLine: (i) => ({ translateToString: (trim) => (trim ? lines[i - 10] : lines[i - 10] + '   ') }) } } };
    const rows = S.xtermRows(term);
    eq(JSON.stringify(rows), JSON.stringify(lines), 'the rows from viewportY down, trailing spaces trimmed');
    eq(JSON.stringify(S.xtermRows(null)), '[]', 'no terminal: no rows');
  }

  process.stdout.write(`\nauto-mode-switch: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})();
