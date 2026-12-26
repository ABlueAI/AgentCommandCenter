'use strict';
// Run: node app/goal-loop/goal-launch-main.test.js
// S47 piece 2, part 2: main.js's goal-pane wiring. The command builder is run in a vm (as
// fence-launch-flags.test.js does); pty-start's order of checks, writes and undo is read from its
// source; the goal hook's merge into the launch's one --settings (S96) is run directly.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const G = require('./goal-launch');
const connectorLaunch = require('../connector-launch');
const { withStopHook } = require('../composer/lane-receipt');
const { authorityArgs } = require('../authority-level');
const safePhraseMod = require('../composer/safe-phrase');
const { openingPromptArg, INVALID_OPENING_PROMPT } = require('../opening-prompt');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

// Windows CI checks files out with CRLF; the regexes below are written with LF.
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const start = main.indexOf('function buildAgentCommand(');
const end = main.indexOf('// Video-scout: download a video', start);
const build = vm.runInNewContext(main.slice(start, end) + '\nbuildAgentCommand;', {
  connectorLaunch, ROLE_ARG_ENV: 'MAKO_LAUNCH_ROLE_ARG', ROLE_SETTINGS_ENV: 'MAKO_LAUNCH_ROLE_SETTINGS',
  sessionMemoryMod: require('../session-memory'),
  AGENT_CMD: { claude: 'claude', codex: 'codex', gemini: 'gemini' },
  VALID_ROLES: new Set(['builder']), VALID_MODELS: new Set(), VALID_EFFORTS: new Set(),
  CLI_DENIED_TOOLS: [], pageReaderMod: require('../page-reader'), authorityArgs, safePhraseMod,
  webScoutFenceLogPrefix: () => '', openingPromptArg, INVALID_OPENING_PROMPT, goalLaunch: G,
});
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const CLAUDE = { kind: 'cli', role: null, cli: 'claude', fenced: false, videoScout: false };
// S96: pty-start hands every Claude launch an apps-off definition (main.js appsOffDefinition).
const OFF = Object.freeze({ ok: true, roleArg: null, settingsArg: 'apps-off', appsOff: true, appsOffFlags: ['--strict-mcp-config'] });

console.log('the goal pane command');
const plain = build({}, CLAUDE, null, SESSION, false, OFF, null);
const goal = build({}, CLAUDE, null, SESSION, false, OFF, null, 'Make every test pass');
eq(goal, plain.replace(' --session-id ', ' "Make every test pass" --session-id '),
  'the same bare Claude command, with its one --settings (the goal hook merged in by pty-start) and the prompt before the session id');
assert((goal.match(/ --settings /g) || []).length === 1, 'one --settings only, never a second for the goal');
assert(goal.indexOf(' --disallowedTools ') < goal.indexOf(' --settings '), '--settings ends the variadic deny list before the prompt');
const high = { ...CLAUDE, permissionMode: 'auto' };
const goalHigh = build({}, high, null, SESSION, false, OFF, null, 'Go');
assert(goalHigh.startsWith(build({}, high, null, SESSION, false, OFF, null).split(' --session-id ')[0] + ' "Go"'), 'at an authority level too, the level\'s own lists come first');
eq(build({}, CLAUDE, null, SESSION, false, OFF, null, undefined), plain, 'no goal: the command is unchanged');
for (const bad of ['', 'say "x"', '$env:X', 42]) {
  let threw = null;
  try { build({}, CLAUDE, null, SESSION, false, OFF, null, bad); } catch (e) { threw = e.message; }
  eq(threw, INVALID_OPENING_PROMPT, `the builder refuses its own bad goal prompt: ${JSON.stringify(bad)}`);
}
const codex = build({}, { kind: 'cli', role: null, cli: 'codex', fenced: false, videoScout: false }, null, null, false, undefined, null, 'Go');
assert(!codex.includes('--settings'), 'a Codex pane never gets the goal settings (pty-start refuses it before this)');

console.log('pty-start\'s order');
const ptyAt = main.indexOf("ipcMain.handle('pty-start'");
const pty = main.slice(ptyAt, main.indexOf('// TURN ADMISSION BUDGET', ptyAt));
const at = (needle) => { const i = pty.indexOf(needle); assert(i >= 0, `pty-start has: ${needle.slice(0, 70)}`); return i; };
assert(/'cols', 'rows', 'goal',\n\]\);/.test(main), 'goal is a known pty-start field');
assert(/return goalLaunch\.goalLaunchRefusal\(opts\.goal, launch, opts\);\n\}/.test(main), 'classification checks the goal (ptyLaunchInputRefusal)');
const shim = at('goalLaunch.prepareGoalShim(');
const claim = at('const admissionLaunch = prepareAdmissionPaneLaunch(');
const minted = at('const claudeSessionId = resumeSessionId');
const write = at('goalLaunch.startGoalState(cwd, goal, claudeSessionId)');
const cmd = at("goal ? goal.prompt : undefined); // role / bare CLI");
const env = at("const ptyEnv = buildPtyEnv({");
const spawn = at("p = pty.spawn('powershell.exe'");
assert(at("if (process.platform !== 'win32') return refuse(goalLaunch.REASON.NOT_WINDOWS);") < shim, 'off Windows a goal is refused before anything is written');
assert(shim < claim, 'the shim and settings are prepared before the admission claim');
const merge = at('settings: withStopHook(definition && definition.settings ? definition.settings : undefined, goalHookSettings) };');
const off = at('definition = appsOffDefinition(launch, definition);');
assert(shim < merge && merge < off && off < claim, 'the goal hook joins the launch\'s settings before S96 merges the apps-off switches, before the claim');
assert(minted < write && write < cmd && cmd < env && env < spawn, 'the state file is written with the minted session id, before the command, env and spawn');
const writeBlock = pty.slice(write, cmd);
assert(/closeAfterFailedSpawn\(admissionBudget, id, admissionLaunch\);\n      const refused = refuseLaunch\('Pane launch', started\.reason[^\n]*\n(?:[^\n]*\n){0,5}      return refused;/.test(writeBlock), 'a refused state write hands the claim back and refuses visibly');
const buildCatch = pty.slice(cmd, env);
assert(/catch \(error\) \{[\s\S]*?undoGoal\(\);\n      closeAfterFailedSpawn/.test(buildCatch), 'a builder refusal removes the state file');
const spawnCatch = pty.slice(spawn, pty.indexOf("tlog('pty-start: pty.spawn END ok');"));
assert(/undoGoal\(\);/.test(spawnCatch), 'a failed spawn removes the state file');
assert(/const undone = goalLaunch\.undoGoalState\(cwd\);\n    if \(!undone\.ok\) \{[\s\S]*?boundedDetail\(undone\.code\)[\s\S]*?main-error/.test(pty), 'an undo that fails is said on the visible error channel, with its code');
assert(/'goal-settings-build-failed',\n        boundedDetail\(/.test(pty), 'a settings build failure keeps its own reason and the error text');

console.log('the goal hook in the launch\'s one --settings');
{
  const hook = G.goalSettings({ cmdExe: process.platform === 'win32' ? 'C:\\Windows\\System32\\cmd.exe' : '/c/Windows/System32/cmd.exe',
    shimPath: process.platform === 'win32' ? 'C:\\Users\\Blue\\goal-stop-hook.cmd' : '/c/Users/Blue/goal-stop-hook.cmd' });
  const merged = connectorLaunch.appsOffLaunch({ settings: withStopHook(undefined, hook), denyRules: safePhraseMod.PHRASE_DENY_RULES }).settings;
  eq(merged.hooks.Stop, hook.hooks.Stop, 'the goal\'s one Stop hook is in the merged settings');
  assert(connectorLaunch.isAppsOff(merged), 'and apps stay off in the same settings');
  assert(!/MAKO_GOAL_SETTINGS/.test(main) && !/MAKO_GOAL_SETTINGS/.test(fs.readFileSync(path.join(__dirname, '..', 'pty-env.js'), 'utf8')), 'no second settings variable is left in main.js or pty-env.js');
}


console.log('a goal pane\'s loop ends with its pane, and a stopped loop\'s file is cleared only on Blue\'s yes');
const has = (text, label) => assert(main.includes(text), label);
has('if (goalStateWritten) goalPanes.set(id, { cwd, sessionId: claudeSessionId });', 'a goal pane is recorded only after its process started and its state file was written');
{
  const exitAt = main.indexOf('p.onExit((exit) => {'); // node-pty beta.19's exit handler takes `exit` (from main)
  const endAt = main.indexOf('endGoalPane(id);', exitAt);
  assert(exitAt > 0 && endAt > exitAt && endAt < main.indexOf('win.webContents.send(\'pty-exit\'', exitAt), 'the process exit ends the pane\'s loop (its own state file goes)');
  const retire = main.indexOf('function retirePtyPane(id, stopReason) {');
  assert(retire > 0 && main.indexOf('endGoalPane(id);', retire) - retire < 450, 'closing the pane ends its loop too');
}
has("if (started.reason === 'goal-loop-running' && !goalLoopLiveIn(cwd)) refused.stoppedLoop = true;", 'a "loop running" refusal says stopped only when no live goal pane runs in that folder');
{
  const at = main.indexOf("handleTrustedIpc('goal-clear-stopped', (cwd) => {");
  assert(at > 0, 'the clear goes through the trusted-sender IPC gate');
  const body = main.slice(at, main.indexOf('\n});', at));
  assert(body.indexOf('resolvePtyWorkingDirectory(cwd,') > 0 && body.indexOf('resolvePtyWorkingDirectory(cwd,') < body.indexOf('clearStoppedGoalState('), 'the folder passes pty-start\'s own folder check before anything is removed');
  assert(body.includes('[...goalPanes.values()].map((g) => g.cwd)'), 'and the live goal panes\' folders are passed in, so a running loop is never cleared');
}


console.log('the dialog half: preload and the renderer offer the clear (review run 3)');
{
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8').replace(/\r\n/g, '\n');
  assert(preload.includes("goalClearStopped: (cwd) => ipcRenderer.invoke('goal-clear-stopped', cwd),"), 'preload exposes goalClearStopped as an invoke of goal-clear-stopped');
  const app = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  assert(app.includes("if (res.error === 'goal-loop-running' && res.stoppedLoop === true && opts.goal) offerClearStoppedGoal(worktree);"), 'the renderer offers the clear only for a stopped loop\'s refusal on a goal launch');
  const offer = app.slice(app.indexOf('async function offerClearStoppedGoal(worktree) {'), app.indexOf('// S47 piece 2: the "Run as a goal loop" choice'));
  assert(/window\.confirm\(ask\)/.test(offer) && offer.indexOf('window.confirm(ask)') < offer.indexOf('cc.goalClearStopped(worktree)'), 'and asks Blue before it calls main');
  assert(main.includes("refused.stoppedLoop = true") && app.includes('res.stoppedLoop === true'), 'main and the renderer use the same field name');
  has("else if (started.reason === 'goal-loop-running') tlog('Goal loop: a goal pane still open in this folder holds the loop; close that pane to end it and clear its file');", 'a loop held by an open pane says how to free the folder');
}

console.log(`\ngoal-launch-main: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
