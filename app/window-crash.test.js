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
  const seen = { asked: [], did: [], log: [], answers: [] };
  const crash = createWindowCrash({
    showMessageBox: (o) => { seen.asked.push(o); return new Promise((resolve, reject) => seen.answers.push({ give: (response) => resolve({ response }), fail: reject })); },
    windowOpen: () => true,
    paneCount: () => 2,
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
    await crash.gone({ reason: 'clean-exit', exitCode: 0 });
    check('a page that ended properly is not a crash', seen.asked.length === 0 && seen.log.length === 0, seen);
  }
  {
    const { seen, crash } = rig({ windowOpen: () => false });
    await crash.gone(CRASHED);
    check('nor is one whose window is already closed', seen.asked.length === 0, seen);
  }
  {
    const { seen, crash } = rig();
    crash.quitting();
    await crash.gone(CRASHED);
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
    check('a dialog that fails is logged, with what to do', seen.did.length === 0 && /no dialog.*Close Mako and open it again/.test(seen.log[1]), seen.log);
  }

  const two = crashDialog(CRASHED, 2);
  check('the default and the Esc answer are "Not now", so a stray key stops no agent', two.defaultId === NOT_NOW && two.cancelId === NOT_NOW && two.buttons[NOT_NOW] === 'Not now' && two.buttons[RESTART] === 'Restart Mako');
  check('it says how many panes run and that a restart stops them', /^2 panes are still running/.test(two.detail) && /Restart Mako stops them/.test(two.detail), two.detail);
  check('one pane reads right', /^1 pane is still running/.test(crashDialog(CRASHED, 1).detail) && /stops it and/.test(crashDialog(CRASHED, 1).detail));
  check('no pane reads right', /^No pane was running\./.test(crashDialog(CRASHED, 0).detail));
  check('the reason is shown, and anything that isn\'t Electron\'s word is "?"', crashText(CRASHED) === 'crashed, code 5' && crashText({ reason: 'A\nB', exitCode: 'x' }) === '?, code ?' && crashText() === '?, code ?');

  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const listener = main.slice(main.indexOf("win.webContents.on('render-process-gone'"), main.indexOf("win.webContents.on('destroyed'"));
  check('main.js asks when its window\'s page is gone', /\(_event, details\) => \{/.test(listener) && /windowCrash\.gone\(details\);/.test(listener), listener);
  check('main.js tells it when Mako starts to close', /app\.on\('before-quit', \(\) => \{ windowCrash\.quitting\(\); \}\);/.test(main));
  check('main.js restarts through Electron and an ordinary quit', /relaunch: \(\) => app\.relaunch\(\),\r?\n\s*quit: \(\) => app\.quit\(\),/.test(main));

  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'window-crash.yml'), 'utf8');
  check('CI crashes the real window on every pull request, on Windows', /^ {2}pull_request:/m.test(yml) && /runs-on: windows-latest/.test(yml) && /run: node e2e\/window-crash\.js --artifacts e2e-artifacts\r?$/m.test(yml) && !/continue-on-error/.test(yml));
}

run().then(() => {
  process.stdout.write(`\nwindow-crash: ${passed} passed, ${failed} failed\n`);
  if (failed || passed !== 24) process.exit(1);
}, (e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
