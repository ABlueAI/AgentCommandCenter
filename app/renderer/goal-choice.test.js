'use strict';
// Run: node app/renderer/goal-choice.test.js
// S47 piece 2, part 2: the New Agent dialog's goal-loop choice (goal-choice.js), its wiring in app.js
// and index.html, and its agreement with main's own checks (app/goal-loop/goal-launch.js).

const fs = require('node:fs');
const path = require('node:path');
const C = require('./goal-choice');
const G = require('../goal-loop/goal-launch');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const CLAUDE = { ok: true, kind: 'cli', role: null, cli: 'claude', fenced: false, videoScout: false };

console.log('readGoal');
eq(C.readGoal({ enabled: false, prompt: 'x', doneCondition: '', cap: 'bad' }), { ok: true, goal: null }, 'off: no goal, whatever the fields say');
eq(C.readGoal({ enabled: true, prompt: '  Make every test pass ', doneCondition: ' ALL  TESTS PASS ', cap: ' 12 ' }),
  { ok: true, goal: { prompt: 'Make every test pass', doneCondition: 'ALL TESTS PASS', maxIterations: 12 } }, 'on: trimmed fields, spaces collapsed in the done-condition, the cap as a number');
eq(C.readGoal({ enabled: true, prompt: 'Go', doneCondition: '', cap: '1' }).goal, { prompt: 'Go', doneCondition: '', maxIterations: 1 }, 'no done-condition is allowed');
for (const [fields, field, label] of [
  [{ prompt: '', cap: '5' }, 'prompt', 'no prompt'],
  [{ prompt: 'say "hi"', cap: '5' }, 'prompt', 'a quote in the prompt'],
  [{ prompt: '-x', cap: '5' }, 'prompt', 'a prompt starting with -'],
  [{ prompt: 'Go', doneCondition: '<done>', cap: '5' }, 'done', 'a < in the done-condition'],
  [{ prompt: 'Go', doneCondition: 'null', cap: '5' }, 'done', 'the done-condition "null"'],
  [{ prompt: 'iteration: 3 more tests', cap: '5' }, 'prompt', 'a prompt starting with "iteration: " (the hook would rewrite it)'],
  [{ prompt: 'Go', cap: '' }, 'cap', 'no cap'],
  [{ prompt: 'Go', cap: '0' }, 'cap', 'a cap of 0'],
  [{ prompt: 'Go', cap: '201' }, 'cap', 'a cap over 200'],
  [{ prompt: 'Go', cap: '2.5' }, 'cap', 'a cap that is not whole'],
  [{ prompt: 'Go', cap: '1e2' }, 'cap', 'a cap in exponent form'],
]) {
  const r = C.readGoal({ enabled: true, doneCondition: '', ...fields });
  assert(r.ok === false && r.field === field && typeof r.error === 'string' && r.error.length > 0, `refused with a reason: ${label}`);
}

console.log('every goal the dialog accepts, main accepts too');
for (const fields of [
  { prompt: 'Make every test in app pass', doneCondition: 'ALL TESTS PASS', cap: '10' },
  { prompt: "Fix the lint errors (all of them), then stop: it's fine", doneCondition: '', cap: '200' },
  { prompt: 'a', doneCondition: 'x', cap: '1' },
  { prompt: "Every allowed mark: . , / ! ? _ : ( ) ' - and 0-9", doneCondition: 'OK', cap: '3' },
]) {
  const r = C.readGoal({ enabled: true, ...fields });
  eq(r.ok && G.goalLaunchRefusal(r.goal, CLAUDE, { cwd: path.resolve('worktree') }), null, `main accepts: ${fields.prompt}`);
}

console.log('goalAllowed');
assert(C.goalAllowed('plain', 'claude'), 'Plain with Claude');
for (const [role, cli] of [['plain', 'codex'], ['plain', 'gemini'], ['builder', 'claude'], ['web-scout', 'claude']]) {
  assert(!C.goalAllowed(role, cli), `not ${role} with ${cli}`);
}

console.log('the dialog and its wiring');
// Windows CI checks files out with CRLF; the regexes below are written with LF.
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
for (const id of ['goalRow', 'goalEnabled', 'goalFields', 'goalPrompt', 'goalDone', 'goalCap', 'goalError']) {
  assert(html.includes(`id="${id}"`), `index.html has #${id}`);
}
assert(/<div id="goalRow" class="modal-opt hidden">/.test(html), 'the goal row starts hidden');
assert(html.indexOf('src="goal-choice.js"') > 0 && html.indexOf('src="goal-choice.js"') < html.indexOf('src="app.js"'), 'goal-choice.js loads before app.js');
assert(/initialPrompt: opts\.initialPrompt, goal: opts\.goal \|\| undefined,/.test(app), 'openInAppTerminal passes the goal to ptyStart');
assert(/const goal = role === 'plain' \? readGoalChoice\(\) : null;\n  if \(goal === undefined\) return;\n  if \(needsWorktree\) closeModal\(\);/.test(app), 'a refused goal returns before the dialog closes or a worktree is made');
assert(/launchWorktreeAgent\(\{ repo, role, cli: chosenCli, hardTask, name: input, taskText: agentTaskText, goal \}\)/.test(app), 'the dialog hands the goal to the worktree launch');
assert(/opened\(goal \? \{ worktree: res\.worktree, cli: chosenCli, goal \} : \{ worktree: res\.worktree, cli: chosenCli \}\)/.test(app), 'the Plain launch passes it on');
assert(/launchOne: \(pane, onRefused\) => launchWorktreeAgent\(\{\n        repo: crewRepo, role: pane\.role, cli: pane\.cli, hardTask: pane\.hard === true,\n        name: pane\.name, taskText: pane\.task, waitForStart: true, onRefused,\n        initialPrompt: pane\.role === 'builder' && pane\.task \? pane\.task : undefined,\n      \}\)/.test(app), 'a crew pane never gets a goal');
assert(/resetGoalRow\(\);/.test(app.slice(app.indexOf('function openModal()'))), 'opening the dialog resets the goal fields');

console.log(`\ngoal-choice: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
