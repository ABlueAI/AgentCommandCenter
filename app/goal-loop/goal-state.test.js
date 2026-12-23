'use strict';
// Run: node app/goal-loop/goal-state.test.js
//
// S47 piece 2: the goal loop's state file (goal-state.js). Mako writes it in ralph-loop's layout, so
// the ported hook reads it unchanged; every field is checked first, and a bad one writes nothing.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { STATE_FILE, runStopHook } = require('./stop-hook');
const { MAX_CAP, GoalStateError, writeGoalState, readGoalState, clearGoalState, renderState } = require('./goal-state');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  ✗ FAIL: ' + label + '\n'); failed++; }
}

const roots = [];
function tempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-goal-state-'));
  roots.push(dir);
  return dir;
}

const good = { prompt: 'Make the tests pass.', completionPromise: 'ALL TESTS PASS', maxIterations: 10, sessionId: 'a1b2-c3' };
const fixedNow = () => new Date('2026-12-22T22:00:00.123Z');

console.log('\nThe file, in the setup script\'s layout');
{
  const cwd = tempProject();
  const file = writeGoalState(cwd, good, { now: fixedNow });
  assert(file === path.join(cwd, STATE_FILE), 'written to .claude/ralph-loop.local.md');
  assert(fs.readFileSync(file, 'utf8') === [
    '---', 'active: true', 'iteration: 1', 'session_id: a1b2-c3', 'max_iterations: 10',
    'completion_promise: "ALL TESTS PASS"', 'started_at: "2026-12-22T22:00:00Z"', '---', '', 'Make the tests pass.', '',
  ].join('\n'), 'byte for byte the setup script\'s heredoc');
  const back = readGoalState(cwd);
  assert(back.iteration === 1 && back.maxIterations === 10 && back.completionPromise === 'ALL TESTS PASS', 'read back for the pane header');
  assert(!fs.readdirSync(path.dirname(file)).some((n) => n.includes('.tmp.')), 'no temp file left');
}
{
  const text = renderState({ prompt: 'p', completionPromise: null, maxIterations: 2, startedAt: 'T' });
  assert(text.includes('\ncompletion_promise: null\n') && text.includes('\nsession_id: \n'), 'no promise is null; no session is empty');
}

console.log('\nRefused, and nothing written');
const cases = [
  ['cap 0 (upstream: unlimited)', { maxIterations: 0 }, 'cap-invalid'],
  ['cap missing', { maxIterations: undefined }, 'cap-invalid'],
  ['cap 2.5', { maxIterations: 2.5 }, 'cap-invalid'],
  ['cap as text', { maxIterations: '10' }, 'cap-invalid'],
  ['cap over ' + MAX_CAP, { maxIterations: MAX_CAP + 1 }, 'cap-invalid'],
  ['promise with a quote', { completionPromise: 'say "done"' }, 'promise-invalid'],
  ['promise with a newline', { completionPromise: 'a\nmax_iterations: 0' }, 'promise-invalid'],
  ['promise with a tag', { completionPromise: 'a</promise>' }, 'promise-invalid'],
  ['promise with double spaces', { completionPromise: 'ALL  PASS' }, 'promise-invalid'],
  ['promise with a trailing space', { completionPromise: 'ALL ' }, 'promise-invalid'],
  ['promise "null"', { completionPromise: 'null' }, 'promise-invalid'],
  ['promise empty', { completionPromise: '' }, 'promise-invalid'],
  ['prompt empty', { prompt: '  \n' }, 'prompt-empty'],
  ['prompt with a --- line', { prompt: 'a\n---\nb' }, 'prompt-invalid'],
  ['prompt with an iteration line', { prompt: 'a\niteration: 9' }, 'prompt-invalid'],
  ['prompt with CRLF', { prompt: 'a\r\nb' }, 'prompt-invalid'],
  ['session id with a newline', { sessionId: 'x\nmax_iterations: 0' }, 'session-invalid'],
  ['session id with spaces', { sessionId: 'a b' }, 'session-invalid'],
  ['session id null', { sessionId: null }, 'session-invalid'],
  ['session id a number', { sessionId: 7 }, 'session-invalid'],
  ['promise undefined', { completionPromise: undefined }, 'promise-invalid'],
  ['promise with U+2028', { completionPromise: 'A\u2028B' }, 'promise-invalid'],
  ['promise too long', { completionPromise: 'x'.repeat(201) }, 'promise-too-long'],
  ['prompt too long', { prompt: 'x'.repeat(20001) }, 'prompt-too-long'],
];
for (const [label, change, code] of cases) {
  const cwd = tempProject();
  let err = null;
  try { writeGoalState(cwd, { ...good, ...change }); } catch (e) { err = e; }
  assert(err instanceof GoalStateError && err.code === code && !fs.existsSync(path.join(cwd, STATE_FILE)), label + ': ' + code);
}

for (const cap of [1, MAX_CAP]) {
  const cwd = tempProject();
  writeGoalState(cwd, { ...good, maxIterations: cap });
  assert(readGoalState(cwd).maxIterations === cap, 'a cap of ' + cap + ' is accepted');
}

console.log('\nOne loop at a time');
{
  const cwd = tempProject();
  writeGoalState(cwd, good);
  const before = fs.readFileSync(path.join(cwd, STATE_FILE), 'utf8');
  let err = null;
  try { writeGoalState(cwd, { ...good, prompt: 'Other.' }); } catch (e) { err = e; }
  assert(err && err.code === 'loop-running' && fs.readFileSync(path.join(cwd, STATE_FILE), 'utf8') === before, 'a running loop is never overwritten');
}
{
  // The race: a loop appears between the check and the write; link refuses, the temp file goes.
  const cwd = tempProject();
  const target = path.join(cwd, STATE_FILE);
  const racing = { ...fs, existsSync: (p) => (p === target ? false : fs.existsSync(p)) };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'theirs');
  let err = null;
  try { writeGoalState(cwd, good, { fsImpl: racing }); } catch (e) { err = e; }
  assert(err && err.code === 'loop-running' && fs.readFileSync(target, 'utf8') === 'theirs', 'a loop that appears mid-write is kept');
  assert(!fs.readdirSync(path.dirname(target)).some((n) => n.includes('.tmp.')), 'and the temp file is removed');
}

{
  const cwd = tempProject();
  const file = path.join(cwd, STATE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp.55', 'left over');
  let err = null;
  try { writeGoalState(cwd, good, { pid: 55 }); } catch (e) { err = e; }
  assert(err && err.code === 'temp-exists' && err.message.includes('.tmp.55') && !fs.existsSync(file),
    'a leftover temp file: refused as temp-exists, naming it; no loop started');
}

console.log('\nReading and stopping');
{
  const cwd = tempProject();
  assert(readGoalState(cwd) === null, 'no loop: null');
  assert(clearGoalState(cwd) === false, 'stopping no loop: false');
  fs.mkdirSync(path.join(cwd, '.claude'));
  fs.writeFileSync(path.join(cwd, STATE_FILE), '---\niteration: 1\nmax_iterations: 0\ncompletion_promise: null\n---\n\np\n');
  assert(readGoalState(cwd).corrupted === true, 'a cap of 0 reads as corrupted, as the hook treats it');
  fs.writeFileSync(path.join(cwd, STATE_FILE), 'garbage');
  assert(readGoalState(cwd).corrupted === true, 'garbage reads as corrupted, not guessed at');
  assert(clearGoalState(cwd) === true && !fs.existsSync(path.join(cwd, STATE_FILE)), 'stopping by hand removes the file');
}

console.log('\nWhat Mako writes, the hook reads');
{
  const cwd = tempProject();
  writeGoalState(cwd, { prompt: 'Line one.\n\nLine two.', completionPromise: 'SHIPPED', maxIterations: 4, sessionId: 's' });
  const tp = path.join(cwd, 't.jsonl');
  fs.writeFileSync(tp, JSON.stringify({ message: { role: 'assistant', content: [{ type: 'text', text: 'working' }] } }).replace('"role": "', '"role":"') + '\n');
  const r = runStopHook({ hookInput: JSON.stringify({ session_id: 's', transcript_path: tp }), cwd });
  const out = JSON.parse(r.stdout);
  assert(out.reason === '\nLine one.\n\nLine two.' && out.systemMessage.includes('<promise>SHIPPED</promise>'), 'the prompt (with the leading blank line the hook keeps) and the promise come back');
  assert(readGoalState(cwd).iteration === 2, 'and the header reads iteration 2');
}

for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
