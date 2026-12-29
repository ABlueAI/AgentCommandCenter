'use strict';
// Run: node app/window-crash.test.js
//
// What Mako asks when its window crashes, and what each answer does (window-crash.js); that main.js is
// wired to it; and that CI runs the real-window check (app/e2e/window-crash.js).

const fs = require('fs');
const path = require('path');
const { createWindowCrash, crashDialog, crashText, RESTART, NOT_NOW } = require('./window-crash.js');

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed++; process.stdout.write(`  ✓ ${label}\n`); }
  else { failed++; process.stdout.write(`  x ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); }
}

function rig(overrides) {
  const seen = { asked: [], did: [], log: [], boxes: [], answers: [] };
  const crash = createWindowCrash({
    showMessageBox: (o) => { seen.asked.push(o); return new Promise((resolve, reject) => seen.answers.push({ give: (response) => resolve({ response }), fail: reject })); },
    windowOpen: () => true,
    showErrorBox: (title, text) => seen.boxes.push(text),
    running: () => ({ panes: 2, composer: false }),
    relaunch: () => seen.did.push('relaunch'),
    quit: () => seen.did.push('quit'),
    log: (line) => seen.log.push(line),
    ...overrides,
  });
  return { seen, crash };
}
const CRASHED = { reason: 'crashed', exitCode: 5 };

async function run() {
  for (const reason of ['crashed', 'killed', 'oom', 'abnormal-exit', 'launch-failed', 'integrity-failure']) {
    const { seen, crash } = rig();
    crash.gone({ reason, exitCode: 1 });
    check(`"${reason}" is asked about`, seen.asked.length === 1 && seen.log[0].includes(reason), seen);
  }
  {
    const { seen, crash } = rig();
    crash.gone({ reason: 'clean-exit', exitCode: 0 });
    check('a page that ended properly is not a crash', seen.asked.length === 0 && seen.log.length === 0, seen);
  }
  {
    const { seen, crash } = rig({ windowOpen: () => false });
    crash.gone(CRASHED);
    check('nor is one whose window is already closed', seen.asked.length === 0, seen);
  }
  {
    const { seen, crash } = rig();
    crash.quitting();
    crash.gone(CRASHED);
    check('nor one that ends while Mako is closing', seen.asked.length === 0, seen);
  }
  {
    const { seen, crash } = rig();
    const done = crash.gone(CRASHED);
    seen.answers[0].give(RESTART);
    await done;
    check('"Restart Mako" arranges the restart, then closes Mako', seen.did.join() === 'relaunch,quit', seen.did);
  }
  {
    const { seen, crash } = rig();
    const done = crash.gone(CRASHED);
    crash.gone(CRASHED);
    check('a second crash while the question is open gets a log line, not a second question', seen.asked.length === 1 && seen.log.length === 2, seen);
    seen.answers[0].give(NOT_NOW);
    await done;
    check('"Not now" restarts nothing and closes nothing', seen.did.length === 0, seen.did);
    crash.gone(CRASHED);
    check('and the next crash asks again', seen.asked.length === 2);
  }
  {
    const { seen, crash } = rig();
    const done = crash.gone(CRASHED);
    crash.quitting();
    seen.answers[0].give(RESTART);
    await done;
    check('an answer given once Mako is closing does not start it again', seen.did.length === 0, seen.did);
  }
  {
    const { seen, crash } = rig();
    const done = crash.gone(CRASHED);
    seen.answers[0].fail(new Error('no dialog'));
    await done;
    check('a dialog that fails is said in an error box and in the log, with what to do', seen.did.length === 0 && /no dialog.*Close Mako and open it again/.test(seen.boxes[0]) && seen.log[1].includes(seen.boxes[0]), seen);
    crash.gone(CRASHED);
    check('and the next crash still asks', seen.asked.length === 2);
  }
  {
    const { seen, crash } = rig({ relaunch: () => { throw new Error('no restart'); }, showErrorBox: () => { throw new Error('no box'); } });
    const done = crash.gone(CRASHED);
    seen.answers[0].give(RESTART);
    await done;
    check('a restart that can\'t be arranged does not close Mako, and a failed error box is logged', seen.did.length === 0 && /no restart/.test(seen.log[2]) && /no box/.test(seen.log[3]), seen);
  }
  {
    const { seen, crash } = rig();
    crash.gone(CRASHED, Promise.resolve());
    check('a video run the crash cut off is named', /Video Scout run was stopped/.test(seen.asked[0].detail), seen.asked);
  }

  const say = (panes, composer) => crashDialog(CRASHED, { panes, composer, scoutStopped: false });
  const two = say(2, false);
  check('the default and the Esc answer are "Not now", so a stray key stops no agent', two.defaultId === NOT_NOW && two.cancelId === NOT_NOW && two.buttons[NOT_NOW] === 'Not now' && two.buttons[RESTART] === 'Restart Mako');
  check('it says how many panes run and that a restart stops them', /stop them: 2 panes\./.test(two.detail) && /Restart Mako stops them and/.test(two.detail) && !/Composer|Video Scout/.test(two.detail), two.detail);
  check('one pane reads right', /stop it: 1 pane\./.test(say(1, false).detail) && /stops it and/.test(say(1, false).detail));
  check('no pane reads right', /^No pane was running\./.test(say(0, false).detail) && !/under Resume/.test(say(0, false).detail));
  check('the Composer alone is named, never "no pane"', /stop it: the Composer\./.test(say(0, true).detail) && !/No pane/.test(say(0, true).detail), say(0, true).detail);
  check('and beside a pane', /stop them: 1 pane and the Composer\./.test(say(1, true).detail), say(1, true).detail);
  check('the reason is shown, and anything that isn\'t Electron\'s word is "?"', crashText(CRASHED) === 'crashed, code 5' && crashText({ reason: 'A\nB', exitCode: 'x' }) === '?, code ?' && crashText() === '?, code ?');

  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const listener = main.slice(main.indexOf("win.webContents.on('render-process-gone'"), main.indexOf("win.webContents.on('destroyed'"));
  check('main.js asks when its window\'s page is gone', /\(_event, details\) => \{/.test(listener) && /const scoutStopped = claudeScout\.shutdown\(\);[^\n]*\n\s*windowCrash\.gone\(details, scoutStopped\);/.test(listener), listener);
  check('main.js tells it when Mako starts to close', /app\.on\('before-quit', \(\) => \{ windowCrash\.quitting\(\); \}\);/.test(main));
  check('main.js counts the panes and the Composer', /running: \(\) => \(\{ panes: ptys\.size, composer: composerPaneHost\.pids\(\)\.length > 0 \}\),/.test(main));
  check('main.js restarts through Electron and an ordinary quit', /relaunch: \(\) => app\.relaunch\(\),\r?\n\s*quit: \(\) => app\.quit\(\),/.test(main));

  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'window-crash.yml'), 'utf8');
  check('CI crashes the real window on every pull request, on Windows', /^ {2}pull_request:/m.test(yml) && /runs-on: windows-latest/.test(yml) && /run: node e2e\/window-crash\.js --artifacts e2e-artifacts\r?$/m.test(yml) && !/continue-on-error/.test(yml));
}

// A run that stops part way (an await nothing answers) must fail, not end quietly with 0.
process.exitCode = 1;
run().then(() => {
  process.stdout.write(`\nwindow-crash: ${passed} passed, ${failed} failed\n`);
  if (!failed && passed === 30) process.exitCode = 0;
}, (e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
