'use strict';
// Run: node app/renderer/authority-choice.test.js
//
// S10: the renderer's level list matches main's, a stored value is validated, and Maximum routes every
// Claude launch (and only Claude launches) to the cloud session instead of a local pane.

const choice = require('./authority-choice.js');
const main = require('../authority-level.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

assert(choice.LEVELS.join(',') === main.LEVELS.join(','), 'the renderer offers exactly main\'s levels, in order');
assert(choice.CLOUD_SESSION_URL === main.CLOUD_SESSION_URL, 'and the same cloud session URL');
assert(choice.LEVELS.every((l) => typeof choice.LABELS[l] === 'string'), 'every level has a label');
assert(choice.LEVELS.includes(choice.DEFAULT_LEVEL) && choice.DEFAULT_LEVEL === 'medium', 'the default level is Medium');

for (const l of choice.LEVELS) {
  const r = choice.normalizeLevel(l);
  assert(r.level === l && r.fellBack === false, `stored "${l}" is kept`);
}
for (const v of [undefined, null]) {
  const r = choice.normalizeLevel(v);
  assert(r.level === 'medium' && r.fellBack === false, `nothing stored (${String(v)}): Medium, nothing to report`);
}
for (const v of ['', 'High', 'bypassPermissions', 'auto', 3, {}]) {
  const r = choice.normalizeLevel(v);
  assert(r.level === 'medium' && r.fellBack === true, `stored ${JSON.stringify(v)}: Medium, and the fallback is reported`);
}

const claudeLaunches = [
  { role: 'builder', cli: 'claude' },
  { role: 'reviewer', cli: 'claude', initialPrompt: 'Review' },
  { role: 'web-scout', cli: 'claude' },
  { role: null, cli: 'claude' },
  { agent: 'claude' },
];
const otherLaunches = [
  { role: null, cli: 'codex' },
  { role: null, cli: 'gemini' },
  {},
  { role: 'video-scout', videoScout: true },
];
for (const o of claudeLaunches) {
  assert(choice.isClaudeLaunch(o), `${JSON.stringify(o)} is a Claude launch`);
  assert(choice.routeLaunch(o, 'maximum') === 'cloud', `${JSON.stringify(o)} at Maximum goes to the cloud`);
  for (const l of ['minimum', 'medium', 'high']) assert(choice.routeLaunch(o, l) === 'local', `${JSON.stringify(o)} at ${l} launches locally`);
}
for (const o of otherLaunches) {
  assert(!choice.isClaudeLaunch(o), `${JSON.stringify(o)} is not a Claude launch`);
  for (const l of choice.LEVELS) assert(choice.routeLaunch(o, l) === 'local', `${JSON.stringify(o)} at ${l} launches locally`);
}
assert(choice.routeLaunch(undefined, 'maximum') === 'local', 'a plain shell (no options) at Maximum launches locally');

let done = false;
(async () => {
  process.stdout.write('\na failed save puts the level back (item 3i (1))\n');
  const run = (saveResults, saved) => {
    const applied = [], logs = [], notes = [];
    let i = 0;
    const s = choice.createSavedLevel({
      saved,
      save: () => { const r = saveResults[i++]; return r instanceof Error ? Promise.reject(r) : Promise.resolve(r); },
      apply: (l) => applied.push(l), log: (l) => logs.push(l), notify: (t) => notes.push(t),
    });
    return { s, applied, logs, notes };
  };
  {
    const { s, applied, notes } = run([{ ok: true }], 'medium');
    assert(await s.choose('high') === true && s.saved() === 'high', 'a saved click keeps its level');
    assert(JSON.stringify(applied) === '["high"]' && notes.length === 0, 'applied once, no notice');
  }
  {
    const { s, applied, logs, notes } = run([new Error('Cannot save settings.json in C:\\x (rename: EBUSY)')], 'medium');
    assert(await s.choose('high') === false, 'a failed save says it failed');
    assert(JSON.stringify(applied) === '["high","medium"]' && s.saved() === 'medium', `the selector and the level go back to the saved level (${JSON.stringify(applied)})`);
    assert(notes.length === 1 && /^Could not save the authority level, so it is back to Medium · accept edits\./.test(notes[0]), `Blue is told in plain words (${notes[0]})`);
    assert(logs.some((l) => /could not save high: Cannot save settings\.json/.test(l)), 'Logs has the reason');
  }
  {
    // A save that throws at once (no promise) is a failure too.
    const applied = [], notes = [];
    const s = choice.createSavedLevel({ saved: 'minimum', save: () => { throw new Error('ipc gone'); }, apply: (l) => applied.push(l), notify: (t) => notes.push(t) });
    assert(await s.choose('high') === false && JSON.stringify(applied) === '["high","minimum"]' && notes.length === 1, 'a save that throws puts the level back too');
  }
  {
    // Two clicks: the first save fails after the second click; only the second's save decides.
    let rejectFirst, resolveSecond;
    const applied = [], notes = [];
    const pending = [new Promise((_, rej) => { rejectFirst = rej; }), new Promise((res) => { resolveSecond = res; })];
    let i = 0;
    const s = choice.createSavedLevel({ saved: 'medium', save: () => pending[i++], apply: (l) => applied.push(l), notify: (t) => notes.push(t) });
    const a = s.choose('high'); const b = s.choose('minimum');
    rejectFirst(new Error('busy')); resolveSecond({ ok: true });
    await a; await b;
    assert(JSON.stringify(applied) === '["high","minimum"]' && notes.length === 0 && s.saved() === 'minimum', `an older failure after a newer click changes nothing (${JSON.stringify(applied)})`);
  }
  {
    // Review run 1 on #1056: the first click's save succeeds, the second's fails. settings.json holds
    // the first click's level, so that is the level to go back to, and the notice names it.
    let resolveFirst, rejectSecond;
    const applied = [], notes = [];
    const pending = [new Promise((res) => { resolveFirst = res; }), new Promise((_, rej) => { rejectSecond = rej; })];
    let i = 0;
    const s = choice.createSavedLevel({ saved: 'medium', save: () => pending[i++], apply: (l) => applied.push(l), notify: (t) => notes.push(t) });
    const a = s.choose('high'); const b = s.choose('minimum');
    resolveFirst({ ok: true }); await a;
    rejectSecond(new Error('busy')); await b;
    assert(JSON.stringify(applied) === '["high","minimum","high"]' && s.saved() === 'high', `an older save that succeeded is what a newer failure goes back to (${JSON.stringify(applied)})`);
    assert(notes.length === 1 && notes[0].includes('back to High · auto'), `and the notice names it (${notes[0]})`);
  }
  {
    // A newer click that fails goes back to the last level that was saved, not to the older click.
    const { s, applied } = run([new Error('a'), new Error('b')], 'medium');
    await s.choose('high'); await s.choose('minimum');
    assert(JSON.stringify(applied) === '["high","medium","minimum","medium"]', `each failure goes back to the saved level (${JSON.stringify(applied)})`);
  }
  {
    const { s } = run([], 'not-a-level');
    assert(s.saved() === 'medium', 'an unknown saved value starts from the default');
  }
  let threw = false; try { choice.createSavedLevel({}); } catch { threw = true; }
  assert(threw, 'save and apply are required');

  process.stdout.write(`\nauthority-choice: ${passed} passed, ${failed} failed\n`);
  done = true;
  if (failed) process.exit(1);
})();
// The async checks above must reach their end: an await that never settles fails the suite.
process.on('exit', () => { if (!done) { process.stderr.write('  ✗ FAIL: the async checks never finished\n'); process.exitCode = 1; } });
