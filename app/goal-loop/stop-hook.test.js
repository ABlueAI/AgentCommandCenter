'use strict';
// Run: node app/goal-loop/stop-hook.test.js
//
// S47 piece 2: the Node port of ralph-loop's Stop hook (stop-hook.js). Upstream has no tests
// (anthropics/claude-plugins-official@30202c7, plugins/ralph-loop), so these are Mako's own: one
// case per branch of the bash script, in its order, plus Mako's two changes (a cap of 0 or over 200 is refused; a missing field says why),
// the bash quirks the port keeps on purpose, and the real hook run as a process the way Claude Code
// runs it (JSON on stdin, the worktree as its working directory).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runStopHook, STATE_FILE, _internal } = require('./stop-hook');
const { writeGoalState } = require('./goal-state');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  ✗ FAIL: ' + label + '\n'); failed++; }
}

const roots = [];
function tempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-goal-loop-'));
  roots.push(dir);
  return dir;
}

function state({ iteration = '1', max = '5', promise = '"ALL TESTS PASS"', session = '', prompt = 'Make the tests pass.' } = {}) {
  return ['---', 'active: true', 'iteration: ' + iteration, 'session_id: ' + session,
    'max_iterations: ' + max, 'completion_promise: ' + promise, 'started_at: "2026-12-22T22:00:00Z"',
    '---', '', prompt, ''].join('\n');
}

function transcriptLine(texts, role = 'assistant') {
  return JSON.stringify({ type: role, message: { role, content: texts.map((t) => ({ type: 'text', text: t })) } })
    .replace('"role": "', '"role":"');
}

const tool = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });

function setup({ stateText = state(), transcript = [transcriptLine(['Working on it.'])], session = 'sess-1' } = {}) {
  const cwd = tempProject();
  if (stateText !== null) {
    fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(cwd, STATE_FILE), stateText);
  }
  const tp = path.join(cwd, 'transcript.jsonl');
  if (transcript !== null) fs.writeFileSync(tp, transcript.join('\n') + '\n');
  const hookInput = JSON.stringify({ session_id: session, transcript_path: tp, hook_event_name: 'Stop', stop_hook_active: false });
  return { cwd, tp, hookInput, stateFile: path.join(cwd, STATE_FILE) };
}

const exists = (f) => fs.existsSync(f);
const read = (f) => fs.readFileSync(f, 'utf8');

console.log('\nNo loop: the stop goes through');
{
  const t = setup({ stateText: null });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.exitCode === 0 && r.stdout === '' && r.stderr === '', 'no state file: exit 0, prints nothing');
}

console.log('\nA missing field ends the hook as bash `set -e` with pipefail did');
for (const field of ['iteration', 'max_iterations', 'completion_promise']) {
  const text = state().split('\n').filter((l) => !l.startsWith(field + ':')).join('\n');
  const t = setup({ stateText: text });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.exitCode === 1 && r.stdout === '' && exists(t.stateFile), 'no ' + field + ': exit 1, no block, state file kept');
  assert(r.stderr.includes("has no '" + field + "' line"), 'and it says which line is missing (Mako: upstream is silent)');
}

console.log('\nSession isolation');
{
  const t = setup({ stateText: state({ session: 'sess-other' }) });
  const before = read(t.stateFile);
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.exitCode === 0 && r.stdout === '' && read(t.stateFile) === before, "another session's loop: no block, file untouched");
}
{
  const t = setup({ stateText: state({ session: 'sess-1' }) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.exitCode === 0 && JSON.parse(r.stdout).decision === 'block', 'the same session: the loop goes on');
}
{
  const t = setup({ stateText: state({ session: '' }) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(JSON.parse(r.stdout).decision === 'block', 'a file with no session id applies to any session (legacy, as upstream)');
}
{
  const t = setup({ stateText: state({ session: 'sess-1' }) });
  const before = read(t.stateFile);
  const r = runStopHook({ hookInput: JSON.stringify({ transcript_path: t.tp }), cwd: t.cwd });
  assert(r.exitCode === 0 && r.stdout === '' && read(t.stateFile) === before, 'hook input with no session id against a pinned loop: no block, untouched');
}
{
  const t = setup({ stateText: state({ session: 'sess-1' }) });
  const r = runStopHook({ hookInput: '{not json', cwd: t.cwd });
  assert(r.exitCode === 5 && r.stdout === '' && exists(t.stateFile), 'hook input that is not JSON: exit 5 (jq failed), no block');
  const r2 = runStopHook({ hookInput: '[1]', cwd: t.cwd });
  assert(r2.exitCode === 5 && r2.stdout === '', 'hook input that is an array: exit 5, as jq cannot index it');
}

console.log('\nCorrupted numbers stop the loop and remove the file');
for (const [label, opts, field] of [
  ['iteration "x"', { iteration: 'x' }, 'iteration'],
  ['iteration "-1"', { iteration: '-1' }, 'iteration'],
  ['max_iterations "ten"', { max: 'ten' }, 'max_iterations'],
  ['max_iterations empty', { max: '' }, 'max_iterations'],
]) {
  const t = setup({ stateText: state(opts) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.exitCode === 0 && r.stdout === '' && !exists(t.stateFile) &&
    r.stderr.includes("Problem: '" + field + "' field is not a valid number"), label + ': stops, file removed, says why');
}
{
  const t = setup({ stateText: state({ iteration: '1\r' }) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(!exists(t.stateFile) && r.stderr.includes('not a valid number'), 'a stray CR in a number: corrupted, file removed');
  const t2 = setup({ stateText: state().replace(/\n/g, '\r\n') });
  const r2 = runStopHook({ hookInput: t2.hookInput, cwd: t2.cwd });
  assert(r2.exitCode === 1 && r2.stdout === '' && exists(t2.stateFile), 'a whole CRLF file has no frontmatter: exit 1, no block, kept (as bash)');
}

console.log("\nMako's change: the cap is required");
{
  const t = setup({ stateText: state({ max: '0' }) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.exitCode === 0 && r.stdout === '' && !exists(t.stateFile), 'max_iterations 0 (upstream: unlimited): no block, file removed');
  assert(r.stderr.includes("'max_iterations' is 0"), 'and it says why');
  const t2 = setup({ stateText: state({ max: '201' }) });
  const r2 = runStopHook({ hookInput: t2.hookInput, cwd: t2.cwd });
  assert(r2.stdout === '' && !exists(t2.stateFile) && r2.stderr.includes("'max_iterations' is 201"), 'a cap over 200, whoever wrote it: no block, file removed');
  const t3 = setup({ stateText: state({ max: '9'.repeat(400) }) });
  const r3 = runStopHook({ hookInput: t3.hookInput, cwd: t3.cwd });
  assert(r3.stdout === '' && !exists(t3.stateFile), 'a 400-digit cap (Infinity as a number): no block, file removed');
  const t4 = setup({ stateText: state({ iteration: '199', max: '200' }) });
  const r4 = runStopHook({ hookInput: t4.hookInput, cwd: t4.cwd });
  assert(JSON.parse(r4.stdout).decision === 'block', 'a cap of exactly 200 still loops');
}

console.log('\nThe cap');
{
  const t = setup({ stateText: state({ iteration: '5', max: '5' }) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.exitCode === 0 && r.stdout === '🛑 Ralph loop: Max iterations (5) reached.\n' && !exists(t.stateFile),
    'iteration equal to the cap: stops with the upstream message, file removed');
}
{
  const t = setup({ stateText: state({ iteration: '9', max: '5' }) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.stdout.includes('Max iterations (5) reached') && !exists(t.stateFile), 'iteration past the cap: stops');
}

console.log('\nThe transcript');
{
  const t = setup({ transcript: null });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.stdout === '' && !exists(t.stateFile) && r.stderr.includes('Transcript file not found') && r.stderr.includes(t.tp),
    'missing transcript: stops, names the path');
}
{
  const t = setup();
  const input = JSON.stringify({ session_id: 'sess-1' });
  const r = runStopHook({ hookInput: input, cwd: t.cwd });
  assert(r.stderr.includes('Expected: null') && !exists(t.stateFile), 'no transcript_path: looks for "null", as jq -r printed, and stops');
}
{
  const t = setup({ transcript: [transcriptLine(['hello'], 'user')] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.stderr.includes('No assistant messages found') && !exists(t.stateFile), 'no assistant line: stops');
}
{
  const t = setup({ transcript: ['{"role":"assistant" not json'] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.stderr.includes('Failed to parse assistant message JSON') && !exists(t.stateFile), 'a broken assistant line: stops');
}
{
  // Only the last 100 assistant lines are read: a broken line further back is never parsed.
  const lines = ['{"role":"assistant" broken'];
  for (let i = 0; i < 100; i++) lines.push(transcriptLine(['step ' + i]));
  const t = setup({ transcript: lines });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(JSON.parse(r.stdout).decision === 'block', 'a broken line 101 assistant lines back is outside the tail');
}

console.log('\nThe completion promise');
{
  const t = setup({ transcript: [transcriptLine(['Done. <promise>ALL TESTS PASS</promise>'])] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.exitCode === 0 && r.stdout === '✅ Ralph loop: Detected <promise>ALL TESTS PASS</promise>\n' && !exists(t.stateFile),
    'the exact promise in tags: stops, file removed');
}
{
  const t = setup({ transcript: [transcriptLine(['<promise>\n  ALL   TESTS\n PASS </promise> and <promise>other</promise>'])] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.stdout.startsWith('✅') && !exists(t.stateFile), 'whitespace is normalised, and the first tag counts');
}
{
  const t = setup({ transcript: [transcriptLine(['<promise>ALL TESTS PASS?</promise>'])] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(JSON.parse(r.stdout).decision === 'block' && exists(t.stateFile), 'a different promise: the loop goes on');
}
{
  const t = setup({ transcript: [transcriptLine(['<promise>ALL TESTS PASS</promise>']), transcriptLine(['Still working.'])] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(JSON.parse(r.stdout).decision === 'block', 'only the last text block counts, not an earlier one');
}
{
  // A turn that ends in tool calls: the last text block is still the one read.
  const t = setup({ transcript: [transcriptLine(['<promise>ALL TESTS PASS</promise>']), tool] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.stdout.startsWith('✅'), 'a later tool_use line does not hide the last text');
}
{
  // Perl's quirk, kept: with no tag, the whole trimmed message is compared with the promise.
  const t = setup({ transcript: [transcriptLine(['  ALL TESTS PASS\n'])] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.stdout.startsWith('✅'), 'no tag, but the message is exactly the promise: stops (upstream behaviour)');
}
{
  const t = setup({ stateText: state({ promise: 'null' }), transcript: [transcriptLine(['<promise>null</promise>'])] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  const out = JSON.parse(r.stdout);
  assert(out.decision === 'block' && /No completion promise set/.test(out.systemMessage), 'no promise: the loop runs to the cap');
}
{
  assert(_internal.promiseText('a\u00a0<promise>x\u00a0y</promise>') === 'x\u00a0y',
    "Perl's ASCII \\s: a no-break space is not collapsed");
}

{
  const t = setup({ transcript: [tool] });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(JSON.parse(r.stdout).decision === 'block' && exists(t.stateFile), 'a turn of tool calls only (no text): the loop goes on');
}
{
  assert(JSON.stringify(_internal.lastAssistantText('')) === JSON.stringify({ ok: false, empty: true }),
    'no assistant lines at all: "Failed to extract" (reached only through the function; the earlier grep check catches it first)');
  assert(_internal.stripQuotes('"A\u2028B"') === 'A\u2028B', 'quotes are stripped round a U+2028, as sed does');
}

console.log('\nThe temp file');
{
  const t = setup();
  fs.writeFileSync(t.stateFile + '.tmp.77', 'planted');
  const before = read(t.stateFile);
  let err = null;
  try { runStopHook({ hookInput: t.hookInput, cwd: t.cwd, pid: 77 }); } catch (e) { err = e; }
  assert(err && err.code === 'EEXIST' && read(t.stateFile) === before && read(t.stateFile + '.tmp.77') === 'planted',
    'a file already at the temp path is never written through: the hook throws, both files unchanged');
}
{
  const t = setup();
  const before = read(t.stateFile);
  const failing = { ...fs, renameSync: () => { const e = new Error('locked'); e.code = 'EBUSY'; throw e; } };
  let err = null;
  try { runStopHook({ hookInput: t.hookInput, cwd: t.cwd, fsImpl: failing, pid: 78 }); } catch (e) { err = e; }
  assert(err && err.code === 'EBUSY' && read(t.stateFile) === before && !exists(t.stateFile + '.tmp.78'),
    'a failed rename: the error is thrown, the temp file removed, the state file unchanged');
}

console.log('\nThe loop goes on: block, the same prompt, one more iteration');
{
  const prompt = 'Fix the build.\n\nThen run the tests.';
  const t = setup({ stateText: state({ iteration: '2', prompt }) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd, pid: 4242 });
  const out = JSON.parse(r.stdout);
  // awk prints every line after the second `---`, the blank one under it included; `$(...)` trims
  // only trailing newlines, so the prompt comes back with a leading "\n", as upstream.
  assert(r.exitCode === 0 && out.decision === 'block' && out.reason === '\n' + prompt, 'blocks and feeds the same prompt back');
  assert(out.systemMessage === '🔄 Ralph iteration 3 | To stop: output <promise>ALL TESTS PASS</promise> (ONLY when statement is TRUE - do not lie to exit!)',
    'the upstream message, with the next iteration');
  assert(/\niteration: 3\n/.test(read(t.stateFile)) && !exists(t.stateFile + '.tmp.4242'), 'the file says iteration 3; no temp file left');
  assert(r.stdout === JSON.stringify(out, null, 2) + '\n', 'printed as jq -n prints it');
}
{
  const t = setup({ stateText: state().replace('Make the tests pass.', '') });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(r.stderr.includes('No prompt text found') && !exists(t.stateFile), 'no prompt: stops, file removed');
}
{
  // awk drops `---` lines in the prompt; sed rewrites every `iteration: ` line; and a `---` line
  // opens one more sed range, so a field-like line under it joins the frontmatter. All kept as
  // upstream; goal-state.js refuses such prompts, so Mako never writes one.
  const t = setup({ stateText: state({ prompt: 'one\n---\ntwo' }) });
  const r = runStopHook({ hookInput: t.hookInput, cwd: t.cwd });
  assert(JSON.parse(r.stdout).reason === '\none\ntwo', 'a `---` line in the prompt is dropped (upstream)');
  const t2 = setup({ stateText: state({ prompt: 'one\niteration: keep me' }) });
  const r2 = runStopHook({ hookInput: t2.hookInput, cwd: t2.cwd });
  assert(JSON.parse(r2.stdout).reason === '\none\niteration: keep me' && read(t2.stateFile).endsWith('one\niteration: 2\n'),
    'an `iteration: ` line in the prompt is fed back, then rewritten in the file (upstream)');
  const t3 = setup({ stateText: state({ prompt: 'one\n---\niteration: 7' }) });
  const r3 = runStopHook({ hookInput: t3.hookInput, cwd: t3.cwd });
  assert(r3.stdout === '' && r3.stderr.includes("'iteration' field is not a valid number") && !exists(t3.stateFile),
    'a `---` then an `iteration:` line in the prompt corrupts the file (upstream)');
}
{
  assert(_internal.frontmatterLines('---\na: 1\n---\nx\n---\nb: 2\n---\n').join('|') === 'a: 1|b: 2',
    "frontmatter is every ---to--- range, as sed's range reads it");
  assert(_internal.fieldValue(['iteration: 1', 'iteration: 2'], 'iteration') === '1\n2', 'two matching lines come back together (and fail the number check)');
  assert(_internal.stripQuotes('"a "b" c"') === 'a "b" c', 'only the outer quotes are stripped');
}

console.log('\nThe real hook, run as Claude Code runs it');
{
  const cwd = tempProject();
  writeGoalState(cwd, { prompt: 'Keep going.', completionPromise: 'DONE', maxIterations: 3, sessionId: 'sess-9' });
  const tp = path.join(cwd, 't.jsonl');
  const run = (text) => {
    fs.writeFileSync(tp, transcriptLine([text]) + '\n');
    return spawnSync(process.execPath, [path.join(__dirname, 'stop-hook.js')], {
      cwd, input: JSON.stringify({ session_id: 'sess-9', transcript_path: tp }), encoding: 'utf8',
    });
  };
  const a = run('not yet');
  assert(a.status === 0 && JSON.parse(a.stdout).reason === '\nKeep going.', 'turn 1: blocked, the prompt fed back');
  const b = run('still not');
  assert(b.status === 0 && JSON.parse(b.stdout).systemMessage.startsWith('🔄 Ralph iteration 3'), 'turn 2: iteration 3');
  const c = run('nope');
  assert(c.status === 0 && c.stdout.includes('Max iterations (3) reached') && !exists(path.join(cwd, STATE_FILE)), 'turn 3: the cap stops it');
  const d = run('after');
  assert(d.status === 0 && d.stdout === '', 'after the loop: the hook lets every stop through');

  writeGoalState(cwd, { prompt: 'Again.', completionPromise: 'DONE', maxIterations: 3, sessionId: 'sess-9' });
  const e = run('All good. <promise>DONE</promise>');
  assert(e.status === 0 && e.stdout.startsWith('✅') && !exists(path.join(cwd, STATE_FILE)), 'the promise stops it at once');

  const spawnRaw = (input) => spawnSync(process.execPath, [path.join(__dirname, 'stop-hook.js')], { cwd, input, encoding: 'utf8' });
  writeGoalState(cwd, { prompt: 'Again.', completionPromise: 'DONE', maxIterations: 3, sessionId: 'sess-9' });
  const g = spawnRaw('{nope');
  assert(g.status === 5 && g.stdout === '', 'the process: hook input that is not JSON exits 5, never 2 (which would block)');
  fs.writeFileSync(path.join(cwd, STATE_FILE), '---\nmax_iterations: 3\ncompletion_promise: null\n---\n\np\n');
  const h = spawnRaw(JSON.stringify({ session_id: 'sess-9', transcript_path: tp }));
  assert(h.status === 1 && h.stdout === '' && h.stderr.includes("no 'iteration' line"), 'the process: a missing field exits 1 and says why');
  fs.rmSync(path.join(cwd, STATE_FILE));

  fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(cwd, STATE_FILE));
  const f = run('x');
  assert(f.status === 0 && f.stdout === '', 'a folder where the file should be is "no loop", as `-f` said');
}

for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
