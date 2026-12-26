'use strict';
// Run: node app/goal-loop/goal-launch.test.js
// S47 piece 2, part 2: starting a bare Claude pane as a goal loop (goal-launch.js), the hook's entry
// script (goal-hook-entry.js), and, on Windows, the whole hook chain as Claude Code spawns it:
// cmd.exe /d /c <shim> -> the runtime as node -> goal-hook-entry.js -> the ported Stop hook.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const G = require('./goal-launch');
const { runGoalHook, stateHasSession, projectDirFrom, doneInstruction } = require('./goal-hook-entry');
const { STATE_FILE } = require('./stop-hook');
const { readGoalState } = require('./goal-state');
const { encodeRoleArg } = require('../role-definition-resolver');
const shimMod = require('../pane-status/pane-status-runtime-shim');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'goal-launch-'));

const CLAUDE = { ok: true, kind: 'cli', role: null, cli: 'claude', fenced: false, videoScout: false };
const GOAL = { prompt: 'Make every test pass', doneCondition: 'ALL TESTS PASS', maxIterations: 5 };
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
// The dialog always names the pane's worktree.
const OPTS = { cwd: path.join(os.tmpdir(), 'worktree') };

console.log('goalLaunchRefusal: where a goal is allowed');
eq(G.goalLaunchRefusal(undefined, CLAUDE, OPTS), null, 'no goal is no refusal');
eq(G.goalLaunchRefusal(null, CLAUDE, OPTS), null, 'a null goal is no refusal');
eq(G.goalLaunchRefusal(GOAL, CLAUDE, OPTS), null, 'a good goal on a bare Claude pane passes');
eq(G.goalLaunchRefusal({ ...GOAL, doneCondition: '' }, CLAUDE, OPTS), null, 'an empty done-condition (none) passes');
for (const [launch, label] of [
  [{ ok: true, kind: 'role', role: 'builder', cli: null, fenced: false, videoScout: false }, 'a role pane'],
  [{ ok: true, kind: 'role', role: 'web-scout', cli: null, fenced: true, videoScout: false }, 'a fenced role'],
  [{ ok: true, kind: 'video-scout', role: 'video-scout', cli: null, fenced: false, videoScout: true }, 'Video Scout'],
  [{ ok: true, kind: 'cli', role: null, cli: 'codex', fenced: false, videoScout: false }, 'a Codex pane'],
  [{ ok: true, kind: 'cli', role: null, cli: 'gemini', fenced: false, videoScout: false }, 'a Gemini pane'],
  [{ ok: true, kind: 'shell', role: null, cli: null, fenced: false, videoScout: false }, 'a plain shell'],
  [{ ...CLAUDE, fenced: true }, 'a Claude pane marked fenced'],
  [undefined, 'no classification'],
]) {
  eq(G.goalLaunchRefusal(GOAL, launch, OPTS), G.REASON.NOT_CLAUDE_PANE, `refused on ${label}`);
}
eq(G.goalLaunchRefusal(GOAL, CLAUDE, { ...OPTS, resumeSessionId: SESSION }), G.REASON.WITH_RESUME, 'refused with a resume');
eq(G.goalLaunchRefusal(GOAL, CLAUDE, { ...OPTS, resumeSessionId: null }), null, 'a null resume id is no resume');
eq(G.goalLaunchRefusal(GOAL, CLAUDE, { ...OPTS, initialPrompt: 'hello' }), G.REASON.WITH_OPENING_PROMPT, 'refused with a separate opening prompt');
eq(G.goalLaunchRefusal(GOAL, CLAUDE, {}), G.REASON.NO_FOLDER, 'refused with no folder (the home-folder fallback would put the state file in ~/.claude)');

console.log('goalLaunchRefusal: the fields');
for (const [goal, reason, label] of [
  ['text', G.REASON.NOT_OBJECT, 'a string'],
  [[GOAL], G.REASON.NOT_OBJECT, 'an array'],
  [{ ...GOAL, extra: 1 }, G.REASON.UNKNOWN_FIELD, 'an unknown field'],
  [{ ...GOAL, sessionId: SESSION }, G.REASON.UNKNOWN_FIELD, 'a session id from the renderer'],
  [{ ...GOAL, prompt: '' }, G.REASON.PROMPT_INVALID, 'an empty prompt'],
  [{ ...GOAL, prompt: 42 }, G.REASON.PROMPT_INVALID, 'a prompt that is not text'],
  [{ ...GOAL, prompt: 'say "hi"' }, G.REASON.PROMPT_INVALID, 'a prompt with a double quote'],
  [{ ...GOAL, prompt: 'run $env:X' }, G.REASON.PROMPT_INVALID, 'a prompt with $'],
  [{ ...GOAL, prompt: 'a`b' }, G.REASON.PROMPT_INVALID, 'a prompt with a backtick'],
  [{ ...GOAL, prompt: 'line one\nline two' }, G.REASON.PROMPT_INVALID, 'a prompt with a newline'],
  [{ ...GOAL, prompt: '--settings=x' }, G.REASON.PROMPT_INVALID, 'a prompt that reads as an option'],
  [{ ...GOAL, prompt: 'a'.repeat(4097) }, G.REASON.PROMPT_INVALID, 'a prompt over 4096 characters'],
  [{ ...GOAL, maxIterations: 0 }, 'goal-cap-invalid', 'a cap of 0 (upstream\'s unlimited)'],
  [{ ...GOAL, maxIterations: 201 }, 'goal-cap-invalid', 'a cap over 200'],
  [{ ...GOAL, maxIterations: '5' }, 'goal-cap-invalid', 'a cap given as text'],
  [{ ...GOAL, maxIterations: 2.5 }, 'goal-cap-invalid', 'a cap that is not whole'],
  [{ prompt: GOAL.prompt, doneCondition: 'x' }, 'goal-cap-invalid', 'no cap'],
  [{ ...GOAL, doneCondition: 'say "done"' }, 'goal-promise-invalid', 'a done-condition with a quote'],
  [{ ...GOAL, doneCondition: '<b>' }, 'goal-promise-invalid', 'a done-condition with < or >'],
  [{ ...GOAL, doneCondition: 'two  spaces' }, 'goal-promise-invalid', 'a done-condition with doubled spaces'],
  [{ ...GOAL, doneCondition: 7 }, 'goal-promise-invalid', 'a done-condition that is not text'],
]) {
  eq(G.goalLaunchRefusal(goal, CLAUDE, OPTS), reason, `refused: ${label}`);
}

console.log('the shim and the hook settings');
// Absolute paths on this platform (CI is Windows; a local run may not be).
const ROOT = process.platform === 'win32' ? 'C:\\' : '/';
const abs = (...parts) => path.join(ROOT, ...parts);
const CMD = abs('Windows', 'System32', 'cmd.exe');
const runtime = abs('Program Files', 'Mako', 'Mako.exe');
const entry = abs('Program Files', 'Mako', 'resources', 'app', 'goal-loop', 'goal-hook-entry.js');
const content = G.buildGoalShimContent(runtime, entry);
eq(content.split('\r\n'), ['@echo off', 'setlocal', 'set "ELECTRON_RUN_AS_NODE=1"', `"${runtime}" "${entry}"`, 'exit /b %ERRORLEVEL%', ''], 'the shim runs the entry on the runtime as node and keeps its exit code');
assert(!/>nul/.test(content), 'the shim does not discard the hook\'s output (it is the loop\'s answer)');
assert(G.buildGoalShimContent(abs('a%b', 'x.exe'), entry).includes('"' + abs('a%%b', 'x.exe') + '"'), 'a single % in a path is doubled for the batch file');
let threw = false;
try { G.buildGoalShimContent(abs('%a%', 'x.exe'), entry); } catch { threw = true; }
assert(threw, 'a path with paired % is refused');
threw = false;
try { G.buildGoalShimContent('relative\\x.exe', entry); } catch { threw = true; }
assert(threw, 'a relative runtime path is refused');

const shimPath = abs('Users', 'blue', 'AppData', 'Roaming', 'Mako', 'goal-loop', 'goal-stop-hook.cmd');
const hook = G.goalHookEntry({ cmdExe: CMD, shimPath });
eq(hook, { type: 'command', command: CMD, args: ['/d', '/c', shimMod.escapeForCmd(shimPath)], timeout: G.HOOK_TIMEOUT_SECONDS }, 'the hook is exec form: cmd.exe /d /c <the caret-escaped shim>');
const spaced = G.goalHookEntry({ cmdExe: CMD, shimPath: abs('Users', 'Blue Name', 'x (1)', 'goal-stop-hook.cmd') });
eq(spaced.args[2], abs('Users', 'Blue^ Name', 'x^ ^(1^)', 'goal-stop-hook.cmd'), 'spaces and cmd metacharacters in the shim path are caret-escaped, as pane status');
threw = false;
try { G.goalHookEntry({ cmdExe: 'cmd.exe', shimPath }); } catch { threw = true; }
assert(threw, 'a cmd.exe that is not an absolute path is refused');
const settings = G.goalSettings({ cmdExe: CMD, shimPath });
eq(Object.keys(settings), ['hooks'], 'the settings carry hooks only');
eq(Object.keys(settings.hooks), ['Stop'], 'one event: Stop');
eq(settings.hooks.Stop.length, 1, 'one Stop group');
const arg = G.goalSettingsArg({ cmdExe: CMD, shimPath: abs('Users', 'Blue Name', 'goal-stop-hook.cmd') }, encodeRoleArg);
assert(!/\s/.test(arg), 'the --settings value is one whitespace-free argument');
// Windows' argv parser turns 2n+1 backslashes before a quote into n backslashes and a literal quote.
const decoded = arg.replace(/(\\*)\\"/g, (m, bs) => bs.slice(0, bs.length / 2) + '"');
eq(JSON.parse(decoded), G.goalSettings({ cmdExe: CMD, shimPath: abs('Users', 'Blue Name', 'goal-stop-hook.cmd') }), 'decoded as Windows argv, the value is exactly the settings');
threw = false;
try { G.goalSettingsArg({ cmdExe: CMD, shimPath }); } catch { threw = true; }
assert(threw, 'goalSettingsArg needs its encoder');

console.log('prepareGoalShim');
{
  const dir = tmp();
  const runtimePath = path.resolve(process.execPath);
  const entryPath = path.join(__dirname, 'goal-hook-entry.js');
  const first = G.prepareGoalShim({ userDataPath: dir, runtimePath, entryPath });
  assert(first.ok === true && first.shimPath === path.join(dir, 'goal-loop', G.SHIM_BASENAME), 'writes the shim under userData/goal-loop');
  eq(fs.readFileSync(first.shimPath, 'utf8'), G.buildGoalShimContent(runtimePath, entryPath), 'with the expected content');
  const mtime = fs.statSync(first.shimPath).mtimeMs;
  const again = G.prepareGoalShim({ userDataPath: dir, runtimePath, entryPath });
  assert(again.ok && fs.statSync(first.shimPath).mtimeMs === mtime, 'leaves an up-to-date shim alone');
  fs.writeFileSync(first.shimPath, 'old');
  const rewritten = G.prepareGoalShim({ userDataPath: dir, runtimePath, entryPath });
  assert(rewritten.ok && fs.readFileSync(first.shimPath, 'utf8') === G.buildGoalShimContent(runtimePath, entryPath), 'rewrites a shim that differs (a new runtime after an update)');
  eq(fs.readdirSync(path.join(dir, 'goal-loop')), [G.SHIM_BASENAME], 'leaves no temp file behind');
  eq(G.prepareGoalShim({ userDataPath: 'relative', runtimePath, entryPath }).reason, G.REASON.SHIM_PATH, 'a relative user-data path is refused');
  eq(G.prepareGoalShim({ userDataPath: dir, runtimePath: 'x.exe', entryPath }).reason, G.REASON.SHIM_PATH, 'a relative runtime path is refused');
  const failing = { ...fs, readFileSync: () => { const e = new Error('denied'); e.code = 'EACCES'; throw e; } };
  const denied = G.prepareGoalShim({ userDataPath: dir, runtimePath, entryPath, fsImpl: failing });
  eq([denied.ok, denied.reason, denied.code], [false, G.REASON.SHIM_WRITE, 'EACCES'], 'an unreadable shim is a visible refusal with its code');
  const noRename = { ...fs, readFileSync: () => 'stale', renameSync: () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } };
  const busy = G.prepareGoalShim({ userDataPath: dir, runtimePath, entryPath, fsImpl: noRename, pid: 4242 });
  eq([busy.ok, busy.reason, busy.code], [false, G.REASON.SHIM_WRITE, 'EBUSY'], 'a failed rename is a visible refusal');
  assert(!fs.existsSync(first.shimPath + '.tmp.4242'), 'and its temp file is removed');
}

console.log('startGoalState and undoGoalState');
{
  const dir = tmp();
  const started = G.startGoalState(dir, GOAL, SESSION);
  assert(started.ok === true && started.file === path.join(dir, STATE_FILE), 'writes the state file in the pane folder');
  const text = fs.readFileSync(started.file, 'utf8');
  assert(text.includes('\nsession_id: ' + SESSION + '\n'), 'bound to the pane\'s session id');
  assert(text.includes('\ncompletion_promise: "ALL TESTS PASS"\n') && text.includes('\nmax_iterations: 5\n'), 'with the done-condition and the cap');
  eq(readGoalState(dir), { iteration: 1, maxIterations: 5, completionPromise: 'ALL TESTS PASS' }, 'and reads back as round 1 of 5');
  eq(G.startGoalState(dir, GOAL, SESSION).reason, 'goal-loop-running', 'a second loop in the same folder is refused');
  assert(G.undoGoalState(dir).ok === true && !fs.existsSync(started.file), 'undo removes it');
  assert(G.undoGoalState(dir).ok === true, 'undo with nothing there is fine');
  eq(G.startGoalState(dir, GOAL, '').reason, G.REASON.SESSION_MISSING, 'refused without a session id');
  eq(G.startGoalState(dir, GOAL, undefined).reason, G.REASON.SESSION_MISSING, 'refused with no session id at all');
  const none = G.startGoalState(dir, { ...GOAL, doneCondition: '' }, SESSION);
  assert(none.ok && fs.readFileSync(none.file, 'utf8').includes('\ncompletion_promise: null\n'), 'an empty done-condition is written as none');
  G.undoGoalState(dir);
  const failing = { ...fs, mkdirSync: () => { const e = new Error('denied'); e.code = 'EPERM'; throw e; } };
  const denied = G.startGoalState(dir, GOAL, SESSION, { fsImpl: failing });
  eq([denied.ok, denied.reason, denied.code], [false, G.REASON.STATE_WRITE, 'EPERM'], 'a failed write is a visible refusal with its code');
  const stuck = { ...fs, rmSync: () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } };
  G.startGoalState(dir, GOAL, SESSION);
  eq(G.undoGoalState(dir, { fsImpl: stuck }), { ok: false, code: 'EBUSY' }, 'undo says when it could not remove the file, with the code');
}

console.log('goal-hook-entry: a state file Mako did not write');
{
  const dir = tmp();
  eq(stateHasSession(dir), null, 'no file: no loop');
  fs.mkdirSync(path.join(dir, '.claude'));
  const foreign = '---\nactive: true\niteration: 1\nsession_id: \nmax_iterations: 5\ncompletion_promise: null\n---\n\nDo it\n';
  fs.writeFileSync(path.join(dir, STATE_FILE), foreign);
  eq(stateHasSession(dir), false, 'an empty session id is not Mako\'s');
  const res = runGoalHook({ hookInput: JSON.stringify({ session_id: SESSION, transcript_path: '/none' }), cwd: dir });
  // Exit 1: Claude Code shows the reason as a hook error, and a non-2 exit never blocks the stop.
  eq([res.exitCode, res.stdout], [1, ''], 'the stop goes through, as a visible hook error');
  assert(/no session id/.test(res.stderr), 'and stderr says why');
  eq(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'), foreign, 'the file is left as it is');
  const noLine = '---\nactive: true\niteration: 1\nmax_iterations: 5\ncompletion_promise: null\n---\n\nDo it\n';
  fs.writeFileSync(path.join(dir, STATE_FILE), noLine);
  eq(stateHasSession(dir), false, 'a file with no session_id line at all is not Mako\'s either');
  const res2 = runGoalHook({ hookInput: JSON.stringify({ session_id: SESSION, transcript_path: '/none' }), cwd: dir });
  assert(res2.exitCode === 1 && res2.stdout === '' && /no session id/.test(res2.stderr), 'and its stop goes through the same way');
  eq(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'), noLine, 'that file is left as it is too');
  let threw = null;
  try { stateHasSession(dir, { fsImpl: { ...fs, readFileSync: () => { const e = new Error('denied'); e.code = 'EACCES'; throw e; } } }); } catch (e) { threw = e.code; }
  eq(threw, 'EACCES', 'an unreadable state file is an error (the entry exits 1), never "no loop"');
}

console.log('goal-hook-entry: Mako\'s own state file goes to the ported hook');
function transcriptWith(dir, text) {
  const t = path.join(dir, 'transcript.jsonl');
  // A Claude Code transcript line, as stop-hook.test.js writes them.
  fs.writeFileSync(t, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n');
  return t;
}
{
  const dir = tmp();
  G.startGoalState(dir, GOAL, SESSION);
  const t = transcriptWith(dir, 'Still working.');
  const res = runGoalHook({ hookInput: JSON.stringify({ session_id: SESSION, transcript_path: t }), cwd: dir });
  const out = JSON.parse(res.stdout);
  // The state file has a blank line after its front matter, as upstream's setup script writes it, and
  // the ported hook feeds back every line after the second `---`: the prompt, after that blank line.
  eq([res.exitCode, out.decision, out.reason], [0, 'block', '\n' + GOAL.prompt + '\n\n' + doneInstruction(GOAL.doneCondition, 2, GOAL.maxIterations)],
    'not done: the stop is blocked, and the prompt is fed back with how to finish');
  eq(readGoalState(dir).iteration, 2, 'and the round count goes up');
  const other = runGoalHook({ hookInput: JSON.stringify({ session_id: 'another-session', transcript_path: t }), cwd: dir });
  eq([other.exitCode, other.stdout], [0, ''], 'another session\'s stop is not touched');
  const doneT = transcriptWith(dir, 'Finished. <promise>ALL TESTS PASS</promise>');
  const fin = runGoalHook({ hookInput: JSON.stringify({ session_id: SESSION, transcript_path: doneT }), cwd: dir });
  assert(fin.exitCode === 0 && fin.stdout === '✅ Ralph loop: Detected <promise>ALL TESTS PASS</promise>\n' && !fs.existsSync(path.join(dir, STATE_FILE)), 'the done-condition said: the stop goes through and the loop ends');
}

console.log('the whole chain, as Claude Code spawns it (Windows only)');
// The runtime here is the test's own node.exe, not Mako's electron.exe: this checks cmd.exe, the shim,
// its quoting and its pass-through of stdin, stdout and the exit code. Electron in node mode under the
// shim is left to the next S47 PR's real-pane check (docs/GOAL-LOOP.md).
if (process.platform !== 'win32') {
  console.log('  - skipped: cmd.exe exists only on Windows (CI runs this on windows-latest)');
} else {
  const userData = tmp();
  const work = tmp();
  // A space and a metacharacter in the folder, the case pane status measured.
  const spacedData = path.join(userData, 'Mako data (1)');
  fs.mkdirSync(spacedData);
  const shim = G.prepareGoalShim({ userDataPath: spacedData, runtimePath: process.execPath, entryPath: path.join(__dirname, 'goal-hook-entry.js') });
  assert(shim.ok, 'the shim is written');
  const h = G.goalHookEntry({ cmdExe: shimMod.resolveCmdExe(process.env), shimPath: shim.shimPath });
  G.startGoalState(work, GOAL, SESSION);
  const t = transcriptWith(work, 'Still working.');
  // Claude Code's exec form: spawn(command, args) with no shell, the hook input on stdin, cwd the project.
  const r = spawnSync(h.command, h.args, { cwd: work, env: { ...process.env, CLAUDE_PROJECT_DIR: work }, input: JSON.stringify({ session_id: SESSION, transcript_path: t }), encoding: 'utf8', windowsHide: true });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { out = null; }
  eq([r.status, out && out.decision, out && out.reason], [0, 'block', '\n' + GOAL.prompt + '\n\n' + doneInstruction(GOAL.doneCondition, 2, GOAL.maxIterations)],
    'cmd.exe -> shim -> runtime -> entry blocks the stop and feeds the prompt back with how to finish');
  if (r.status !== 0 || !out) process.stderr.write(`    stdout: ${r.stdout}\n    stderr: ${r.stderr}\n`);
  eq(readGoalState(work).iteration, 2, 'and the state file in the pane folder counts the round');
  const bad = spawnSync(h.command, h.args, { cwd: work, env: { ...process.env, CLAUDE_PROJECT_DIR: work }, input: 'not json', encoding: 'utf8', windowsHide: true });
  eq(bad.status, 5, 'the hook\'s own exit code comes back through the shim');
}


// Blue's main chat, 2026-12-22: (a) an agent that was done in round 1 never learned the tag, so the
// loop ran all 10 rounds; (b) after `cd app` the hook looked for the state file in app/ and the loop
// ended at round 1 with no word. Both are run here as a whole session: a fake agent that is done from
// round 1 and writes the tag only if the text fed back to it names one, and a hook started in a
// subfolder of the pane's folder. On cc09c2cc both fail (the reason held the prompt alone, and the
// entry read process.cwd()).
const doneAgent = (fedBack) => {
  const m = /exactly as written: (<promise>[^<]*<\/promise>)/.exec(fedBack || '');
  return 'All tests pass, so the goal is done.' + (m ? '\n' + m[1] : '');
};
// One session: the agent answers, the hook runs, until the hook lets the stop through. `hook(dir,
// input)` runs the hook once and returns { status, stdout, stderr }. Returns the rounds the agent ran.
function runSession(dir, agent, hook, cap) {
  let fedBack = null;
  for (let round = 1; round <= cap + 1; round += 1) {
    const t = transcriptWith(dir, agent(fedBack));
    const r = hook(JSON.stringify({ session_id: SESSION, transcript_path: t }));
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { out = null; }
    if (!out || out.decision !== 'block') return { rounds: round, last: r };
    fedBack = out.reason;
  }
  return { rounds: Infinity, last: null };
}
const CAP10 = { ...GOAL, maxIterations: 10 };

console.log('a whole goal session: the agent learns how to finish (fault a)');
{
  const dir = tmp();
  G.startGoalState(dir, CAP10, SESSION);
  const inProcess = (input) => { const r = runGoalHook({ hookInput: input, cwd: dir }); return { status: r.exitCode, stdout: r.stdout, stderr: r.stderr }; };
  const run = runSession(dir, doneAgent, inProcess, CAP10.maxIterations);
  eq(run.rounds, 2, 'an agent that is done in round 1 is stopped by round 2, not at the cap of 10');
  assert(run.last && /Detected <promise>ALL TESTS PASS<\/promise>/.test(run.last.stdout), 'and the loop ends on its done-condition');
  assert(!fs.existsSync(path.join(dir, STATE_FILE)), 'and the state file is gone');
  // The instruction names the exact tag, and says not to write it early.
  const text = doneInstruction('ALL TESTS PASS', 2, 10);
  assert(text.includes('round 2 of 10') && text.includes('<promise>ALL TESTS PASS</promise>') && /Never write that line/.test(text), 'the instruction gives the round, the cap, the exact tag and the warning');
  assert(/no done-condition/.test(doneInstruction(null, 3, 5)) && !doneInstruction(null, 3, 5).includes('<promise>'), 'with no done-condition it says the loop runs to its cap, and names no tag');
  // An agent that is never done still stops at the cap.
  const dir2 = tmp();
  G.startGoalState(dir2, { ...GOAL, maxIterations: 3 }, SESSION);
  const never = runSession(dir2, () => 'Still working.', (input) => { const r = runGoalHook({ hookInput: input, cwd: dir2 }); return { status: r.exitCode, stdout: r.stdout }; }, 3);
  eq(never.rounds, 3, 'an agent that is never done stops at the cap of 3');
}

console.log('the pane\'s folder comes from CLAUDE_PROJECT_DIR, not the current folder (fault b)');
eq(projectDirFrom({ CLAUDE_PROJECT_DIR: path.join(os.tmpdir(), 'wt') }), path.join(os.tmpdir(), 'wt'), 'an absolute CLAUDE_PROJECT_DIR is the folder');
for (const [env, label] of [[{}, 'missing'], [{ CLAUDE_PROJECT_DIR: '' }, 'empty'], [{ CLAUDE_PROJECT_DIR: 'relative' }, 'relative'], [{ CLAUDE_PROJECT_DIR: path.join(os.tmpdir(), 'a\nb') }, 'with a newline']]) {
  eq(projectDirFrom(env), null, `CLAUDE_PROJECT_DIR (${label}) is no folder`);
}
{
  const r = runGoalHook({ hookInput: '{}', cwd: null });
  assert(r.exitCode === 1 && r.stdout === '' && /CLAUDE_PROJECT_DIR/.test(r.stderr), 'with no folder the hook says so and exits 1 (a hook error that never blocks)');
}
// The entry script itself, as a process started in a subfolder (node directly, on every platform).
{
  const work = tmp();
  const sub = path.join(work, 'app');
  fs.mkdirSync(sub);
  G.startGoalState(work, CAP10, SESSION);
  const entry = path.join(__dirname, 'goal-hook-entry.js');
  const spawnEntry = (input) => spawnSync(process.execPath, [entry], { cwd: sub, env: { ...process.env, CLAUDE_PROJECT_DIR: work }, input, encoding: 'utf8' });
  const t = transcriptWith(work, 'Still working.');
  const r = spawnEntry(JSON.stringify({ session_id: SESSION, transcript_path: t }));
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { out = null; }
  eq([r.status, out && out.decision], [0, 'block'], 'an agent that moved to a subfolder keeps its loop: the hook started in app/ blocks the stop');
  eq(readGoalState(work).iteration, 2, 'and the state file in the pane\'s own folder counts the round');
  assert(!fs.existsSync(path.join(sub, STATE_FILE)), 'and no state file is made in the subfolder');
  const noEnv = { ...process.env };
  delete noEnv.CLAUDE_PROJECT_DIR;
  const r2 = spawnSync(process.execPath, [entry], { cwd: sub, env: noEnv, input: JSON.stringify({ session_id: SESSION, transcript_path: t }), encoding: 'utf8' });
  assert(r2.status === 1 && r2.stdout === '' && /CLAUDE_PROJECT_DIR/.test(r2.stderr), 'with no CLAUDE_PROJECT_DIR the process exits 1 and says why, never a silent stop');
}

console.log('both faults through the real chain, as Claude Code spawns it (Windows only)');
if (process.platform !== 'win32') {
  console.log('  - skipped: cmd.exe exists only on Windows (CI runs this on windows-latest)');
} else {
  const userData = tmp();
  const spacedData = path.join(userData, 'Mako data (2)');
  fs.mkdirSync(spacedData);
  const shim = G.prepareGoalShim({ userDataPath: spacedData, runtimePath: process.execPath, entryPath: path.join(__dirname, 'goal-hook-entry.js') });
  assert(shim.ok, 'the shim is written');
  const h = G.goalHookEntry({ cmdExe: shimMod.resolveCmdExe(process.env), shimPath: shim.shimPath });
  const work = tmp();
  const sub = path.join(work, 'app');
  fs.mkdirSync(sub);
  G.startGoalState(work, CAP10, SESSION);
  // The agent did `cd app`: the hook runs there, with the pane's folder in CLAUDE_PROJECT_DIR.
  const viaCmd = (input) => spawnSync(h.command, h.args, { cwd: sub, env: { ...process.env, CLAUDE_PROJECT_DIR: work }, input, encoding: 'utf8', windowsHide: true });
  const run = runSession(work, doneAgent, viaCmd, CAP10.maxIterations);
  eq(run.rounds, 2, 'cmd.exe chain, agent in a subfolder: done in round 1, stopped by round 2');
  if (run.rounds !== 2 && run.last) process.stderr.write(`    stdout: ${run.last.stdout}\n    stderr: ${run.last.stderr}\n`);
  assert(!fs.existsSync(path.join(work, STATE_FILE)) && !fs.existsSync(path.join(sub, STATE_FILE)), 'and the loop\'s state file is gone, with none left in the subfolder');
}


console.log('endGoalState and clearStoppedGoalState');
{
  const dir = tmp();
  G.startGoalState(dir, GOAL, SESSION);
  eq(G.endGoalState(dir, 'another-session'), { ok: true, removed: false }, 'a pane ending leaves another session\'s file alone');
  assert(fs.existsSync(path.join(dir, STATE_FILE)), 'which is still there');
  eq(G.endGoalState(dir, SESSION), { ok: true, removed: true }, 'its own file goes when its pane ends');
  eq(G.endGoalState(dir, SESSION), { ok: true, removed: false }, 'no file is no error');
  const denied = { ...fs, readFileSync: () => { const e = new Error('denied'); e.code = 'EACCES'; throw e; } };
  eq(G.endGoalState(dir, SESSION, { fsImpl: denied }), { ok: false, code: 'EACCES' }, 'an unreadable file is reported, never ignored');
  G.startGoalState(dir, GOAL, SESSION);
  const same = (a, b) => path.resolve(a) === path.resolve(b);
  eq(G.clearStoppedGoalState(dir, [dir], same), { ok: false, reason: 'goal-loop-live' }, 'a folder a live goal pane runs in is never cleared');
  assert(fs.existsSync(path.join(dir, STATE_FILE)), 'and its file stays');
  eq(G.clearStoppedGoalState(dir, [tmp()], same), { ok: true, removed: true }, 'a stopped loop\'s file is cleared');
  eq(G.clearStoppedGoalState(dir, [], same), { ok: true, removed: false }, 'clearing again finds nothing');
  eq(G.clearStoppedGoalState(dir, [], () => { throw new Error('x'); }), { ok: true, removed: false }, 'with no live panes the folder compare is never called');
  eq(G.clearStoppedGoalState(dir, [dir], () => { throw new Error('x'); }), { ok: false, reason: 'goal-clear-check-failed' }, 'a compare that fails refuses');
  // After the clear, a new goal starts in that folder.
  assert(G.startGoalState(dir, GOAL, SESSION).ok, 'and a new goal starts there');
}

console.log(`\ngoal-launch: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
