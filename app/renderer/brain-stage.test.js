'use strict';
// Run: node app/renderer/brain-stage.test.js
// S18: the brain tab's task model, stage layout, Ctrl+F, prompt reader and card keys
// (docs/DESIGN-BRIEF-1.1.md section 4), and its DOM against a small stub (no jsdom dependency).

const B = require('./brain-stage');
const F = require('./in-focus-card');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const steps = [];
let host2 = null;
const NOW = Date.UTC(2026, 10, 26, 15, 0, 0);
const MIN = 60000;
const pane = (id, status, extra) => Object.assign({ id, title: `Task ${id}`, repo: 'AgentCommandCenter', role: 'builder', status, statusSince: NOW - 5 * MIN, lastOutputAt: NOW - MIN }, extra || {});

const PERMISSION_LINES = [
  '● Bash(npm test)',
  ' Bash command',
  '   npm test',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and don\'t ask again for npm test commands in this project',
  '   3. No, and tell Claude what to do differently (esc)',
];
const QUESTION_LINES = [
  'Which store should the history use?',
  '❯ 1. Adapter',
  '  2. Port',
  '  3. Something else',
];

process.stdout.write('\nprompt reader: permission and question menus\n');
{
  const p = B.readPrompt(PERMISSION_LINES);
  eq(p && p.kind, 'permission', 'a "Do you want to" menu starting with Yes is a permission');
  eq(p && p.question, 'Do you want to proceed?', 'the question line above the menu');
  eq(p && p.options.map((o) => o.n), [1, 2, 3], 'three options, counted from 1');
  eq(B.allowOnceOption(p), 1, 'Allow once picks the plain Yes, never "don\'t ask again"');
  const q = B.readPrompt(QUESTION_LINES);
  eq(q && q.kind, 'question', 'any other numbered menu is a question');
  eq(q && q.options.map((o) => o.label), ['Adapter', 'Port', 'Something else'], 'question options');
  eq(B.readPrompt(['no menu here', 'just output']), null, 'no menu: no prompt');
  eq(B.readPrompt(['Pick one', '❯ 2. B', '  3. C']), null, 'a menu that doesn\'t count from 1 is refused');
  eq(B.readPrompt(['Pick one', '❯ 1. A']), null, 'a single option is not a menu');
  eq(B.readPrompt(['Do you want to proceed?', '❯ 1. Yes', '   wrapped continuation', '2. No']), null, 'a menu split by a wrapped line is refused, never guessed');
  eq(B.readPrompt(['Options:', '1. Adapter', '2. Port']), null, 'a numbered list with no cursor is not a menu');
  eq(B.readPrompt(QUESTION_LINES.concat(['Then I went on to say more', 'and more', 'and more', 'and more'])), null, 'a menu with other output after it is not live');
  const widened = { kind: 'permission', question: 'Do you want to proceed?', options: [{ n: 1, label: 'Yes, and don\'t ask again' }, { n: 2, label: 'No' }] };
  eq(B.allowOnceOption(widened), null, 'no plain Yes: Allow once has no option and refuses');
  eq(B.allowOnceOption(B.readPrompt(QUESTION_LINES)), null, 'a question has no Allow once');
  eq(p && [p.detail, p.complete], [['● Bash(npm test)', 'Bash command', 'npm test'], true], 'the command block above the question is kept, back to the topmost tool header');
  const longCmd = ['Bash command'].concat(Array.from({ length: 14 }, (_, i) => `  line ${i + 1} \\`), ['Do you want to proceed?', '❯ 1. Yes', '  2. No']);
  const lp = B.readPrompt(longCmd);
  eq([lp.complete, lp.detail.length, B.allowOnceOption(lp)], [true, 15, 1], 'a 14-line command with its header: every line is on the card');
  const perm = (opts, detail) => ({ kind: 'permission', question: 'Do you want to proceed?', detail: detail === undefined ? ['Bash command', 'npm test'] : detail, complete: true, options: opts.map((label, i) => ({ n: i + 1, label })) });
  for (const w of ['Yes, allow all edits during this session', 'Yes, always allow', 'Yes, and don\'t ask again for this session', 'Yes, and auto-accept edits', 'Yes, bypass permissions']) {
    eq(B.allowOnceOption(perm([w, 'No'])), null, `a widening first "Yes" is never Allow once: "${w}"`);
  }
  eq(B.allowOnceOption(perm(['Yes, allow all edits during this session', 'Yes', 'No'])), 2, 'the plain "Yes" further down is picked');
  eq(B.allowOnceOption(perm(['Yes', 'No'], [])), null, 'no command shown above the question: no Allow once (Open pane only)');
  const a = B.readPrompt(['Bash command', 'npm test', 'Do you want to proceed?', '❯ 1. Yes', '2. No']);
  const eight = B.readPrompt(['Bash command'].concat(Array.from({ length: 8 }, (_, i) => `step ${i + 1}`), ['Do you want to proceed?', '❯ 1. Yes', '2. No']));
  eq([eight.complete, eight.detail.length, B.allowOnceOption(eight)], [true, 9, 1], 'an 8-line command with its header: shown whole, Allow once offered');
  // A command or description line that looks like a header can't hide the lines above it.
  const tricky = (cmd) => B.readPrompt(['Bash command', `  ${cmd}`, '  read file handling fixed', '  Fetch latest changes from origin', 'Do you want to proceed?', '❯ 1. Yes', '  2. No']);
  const t1 = tricky('git commit -m x'), t2 = tricky('rm -rf ~');
  eq([t1.complete, t1.detail[0], t1.detail.length], [true, 'Bash command', 4], 'the topmost header wins: every command line stays on the card');
  assert(B.promptSignature(t1) !== B.promptSignature(t2), 'the signature changes when only the command above a look-alike line changes');
  eq(B.readPrompt(['  Fetch latest changes', 'Do you want to proceed?', '❯ 1. Yes', '  2. No']).complete, false, 'a line that only starts with a header word is not a header');
  // A blank line or a long command can't hide the real header any more.
  const blank = B.readPrompt(['Bash command', '  rm -rf ~/work', '', '  Fetch', '  echo done', 'Do you want to proceed?', '❯ 1. Yes', '  2. No']);
  eq([blank.complete, blank.detail[0], blank.detail.includes('rm -rf ~/work')], [true, 'Bash command', true], 'a blank line inside the request: the scan goes on, and the real header and command are on the card');
  const window = B.readPrompt(['Bash command', 'rm -rf ~', 'Fetch'].concat(Array.from({ length: 10 }, (_, i) => `x${i}`), ['Do you want to proceed?', '❯ 1. Yes', '  2. No']));
  eq([window.complete, window.detail[0], window.detail[1]], [true, 'Bash command', 'rm -rf ~'], 'a long request: every line back to the real header is on the card');
  const dropped = B.readPrompt(['Fetch', 'echo done', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'], { truncated: true });
  eq([dropped.complete, B.allowOnceOption(dropped)], [false, null], 'older lines were dropped: the request is incomplete, no Allow once');
  const tooMany = B.readPrompt(Array.from({ length: 41 }, (_, i) => `l${i}`).concat(['Bash command', 'ls', 'Do you want to proceed?', '❯ 1. Yes', '  2. No']));
  eq(tooMany.complete, false, 'more lines than the reader keeps: incomplete');
  const b2 = B.readPrompt(['Bash command', 'rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '2. No']);
  eq(B.allowOnceOption(perm(['Yes, and remember', 'No'])), null, 'only a plain "Yes" is Allow once ("Yes, and remember" is not)');
  assert(B.promptSignature(a) !== B.promptSignature(b2), 'two requests that differ only in their command have different signatures');
}

process.stdout.write('\ntasks: states, stall watch, usage stop\n');
{
  const t = B.buildTask(pane('pty1', 'attention', { lines: PERMISSION_LINES }), NOW);
  eq([t.state, t.word, t.prompt && t.prompt.kind, t.waitingMin], ['needs', 'Needs you', 'permission', 5], 'attention with a permission menu');
  eq(B.buildTask(pane('pty2', 'working'), NOW).state, 'working', 'working');
  eq(B.buildTask(pane('pty3', 'turn ended'), NOW).state, 'ended', 'turn ended');
  eq([B.buildTask(pane('pty4', 'unknown'), NOW).state, B.buildTask(pane('pty4', 'unknown'), NOW).word], ['idle', 'Status unknown'], 'unknown is queued grey, with its own word, never working');
  eq(B.buildTask(pane('pty5', 'exited'), NOW).state, 'exited', 'exited leaves the stage');
  // S80 (D-161 follow-up 1): a fixture receipt with outcome `failed` shows "Failed" on its node, never "Turn ended".
  {
    const f = B.buildTask(pane('pty6', 'turn ended', { receiptOutcome: 'failed' }), NOW);
    eq([f.state, f.word, f.receiptFailed], ['ended', 'Failed', true], 'a turn that ended with a failed receipt shows Failed, never Turn ended');
    eq(B.buildTask(pane('pty6', 'turn ended', { receiptOutcome: 'done' }), NOW).word, 'Turn ended', 'a done receipt keeps Turn ended');
    eq(B.buildTask(pane('pty6', 'turn ended'), NOW).word, 'Turn ended', 'no receipt keeps Turn ended');
    eq(B.buildTask(pane('pty6', 'turn ended', { receiptOutcome: 'FAILED' }), NOW).word, 'Turn ended', 'only the exact contract value counts');
    const w = B.buildTask(pane('pty6', 'working', { receiptOutcome: 'failed' }), NOW);
    eq([w.state, w.word, w.receiptFailed], ['working', 'Working', undefined], 'an earlier turn\'s failed receipt never marks a pane that is working again');
    const h = B.buildTask(pane('pty6', 'turn ended', { receiptOutcome: 'failed', held: true }), NOW);
    eq([h.state, h.word], ['held', 'Held by Blue'], 'Held by Blue still wins over a failed turn');
  }
  eq([B.buildTask(pane('pty6', 'failed'), NOW).state, B.buildTask(pane('pty6', 'failed'), NOW).word], ['needs', 'Failed'], 'failed needs you');
  eq(B.buildTask(pane('pty7', 'working', { held: true }), NOW).state, 'held', 'held by Blue');
  eq(B.buildTask({ title: 'no id' }, NOW), null, 'no id: no task');
  const stalled = B.buildTask(pane('pty8', 'working', { lastOutputAt: NOW - 20 * MIN }), NOW);
  eq([stalled.state, stalled.stalled, stalled.word], ['needs', true, 'Stalled'], '20 minutes of silence: stalled, red');
  eq(B.buildTask(pane('pty9', 'working', { lastOutputAt: NOW - 19 * MIN }), NOW).stalled, false, '19 minutes: not stalled');
  // Pane status ages a silent working pane into a stale unknown after about 2 minutes: the watch still runs.
  const agedOut = B.buildTask(pane('pty11', 'unknown', { staleFrom: 'working', lastOutputAt: NOW - 20 * MIN }), NOW);
  eq([agedOut.state, agedOut.stalled, agedOut.word], ['needs', true, 'Stalled'], 'working aged into a stale unknown, 20 minutes silent: stalled');
  eq(B.buildTask(pane('pty12', 'unknown', { staleFrom: 'working', lastOutputAt: NOW - 19 * MIN }), NOW).stalled, false, 'aged out but 19 minutes silent: not stalled');
  eq(B.buildTask(pane('pty13', 'unknown', { lastOutputAt: NOW - 30 * MIN }), NOW).stalled, false, 'an unknown that was never working is not stalled');
  const usage = B.buildTask(pane('pty11', 'working', { lastOutputAt: NOW - 60 * MIN, usageResetAt: NOW + 30 * MIN }), NOW);
  assert(usage.stalled === false && /^Waiting for reset at /.test(usage.word), 'a usage stop is "waiting for reset at", never stalled');
  // Issue #463: 5 failed tries in a row stall a pane too, while it still prints output.
  eq(B.STALL_FAILED_TRIES, 5, 'the brain tab stalls at 5 failed tries, as the control room does');
  const triedOut = B.buildTask(pane('ft1', 'failed', { failedTries: 5, lastOutputAt: NOW }), NOW);
  eq([triedOut.state, triedOut.stalled, triedOut.word], ['needs', true, 'Stalled'], '5 failed tries, output just now: stalled');
  const triedWorking = B.buildTask(pane('ft2', 'working', { failedTries: 6, lastOutputAt: NOW }), NOW);
  eq([triedWorking.state, triedWorking.stalled, triedWorking.word], ['needs', true, 'Stalled'], 'working again after 6 failed tries, still printing: stalled');
  eq(B.buildTask(pane('ft3', 'failed', { failedTries: 4, lastOutputAt: NOW }), NOW).stalled, false, '4 failed tries: not stalled');
  eq(B.buildTask(pane('ft4', 'working', { failedTries: 4, lastOutputAt: NOW }), NOW).stalled, false, '4 failed tries while working: not stalled');
  eq(B.buildTask(pane('ft5', 'turn ended', { failedTries: 7 }), NOW).stalled, false, 'a pane whose turn ended is never stalled by old tries');
  eq(B.buildTask(pane('ft6', 'attention', { failedTries: 7 }), NOW).stalled, false, 'a pane waiting on Blue is never stalled by tries');
  eq(B.buildTask(pane('ft7', 'unknown', { staleFrom: 'working', failedTries: 5, lastOutputAt: NOW }), NOW).stalled, true, 'aged from working into a stale unknown with 5 tries: stalled');
  eq(B.buildTask(pane('ft8', 'working', { failedTries: 'x', lastOutputAt: NOW }), NOW).stalled, false, 'a count that is not a number counts as 0');
  eq(B.buildTask(pane('ft10', 'unknown', { failedTries: 5, lastOutputAt: NOW }), NOW).stalled, false, 'an unknown that was never working is not stalled by tries');
  eq(B.buildTask(pane('ft11', 'idle', { failedTries: 5, lastOutputAt: NOW }), NOW).stalled, false, 'an idle pane is not stalled by tries');
  // A pane whose new turn clearly worked after five failed tries is not stalled by them any more.
  eq(B.buildTask(pane('ft12', 'working', { failedTries: 5, recovered: true, lastOutputAt: NOW }), NOW).stalled, false, 'recovered and working: not stalled by tries');
  eq(B.buildTask(pane('ft13', 'working', { failedTries: 5, recovered: true, lastOutputAt: NOW }), NOW).state, 'working', 'and shown as working');
  eq(B.buildTask(pane('ft14', 'unknown', { staleFrom: 'working', failedTries: 5, recovered: true, lastOutputAt: NOW }), NOW).stalled, false, 'recovered then aged into a stale unknown: not stalled by tries');
  eq(B.buildTask(pane('ft15', 'failed', { failedTries: 6, recovered: true, lastOutputAt: NOW }), NOW).stalled, true, 'failed again: stalled whatever the flag says');
  eq(B.buildTask(pane('ft16', 'working', { failedTries: 5, recovered: true, lastOutputAt: NOW - B.STALL_SILENCE_MS }), NOW).stalled, true, 'recovered but 20 minutes silent: stalled on silence');
  eq(B.buildTask(pane('ft17', 'working', { failedTries: 5, recovered: 'yes', lastOutputAt: NOW }), NOW).stalled, true, 'only a true flag counts');
  eq(B.STALL_FAILED_TRIES, require('./stall-watch').FAILED_TRIES, 'the brain tab and the control room stall at the same try');
  const triedUsage = B.buildTask(pane('ft9', 'failed', { failedTries: 9, lastOutputAt: NOW, usageResetAt: NOW + 30 * MIN }), NOW);
  assert(triedUsage.stalled === false && /^Waiting for reset at /.test(triedUsage.word), 'a usage stop wins over failed tries: waiting for reset, never stalled');
  const noPrompt = B.buildTask(pane('pty12', 'attention', { lines: ['idle'] }), NOW);
  eq(noPrompt.prompt, null, 'attention without a menu has no prompt (Open pane only)');
  const hostile = B.buildTask(pane('pty13', 'working', { title: '<img src=x onerror=1>\u0007bell' }), NOW);
  eq(hostile.title, '<img src=x onerror=1> bell', 'control characters are blanked; markup stays plain text');
}

process.stdout.write('\nusage stop from the usage figures: waiting for reset, never Stalled (Codex P2 on 06450b6)\n');
{
  const SW = require('./stall-watch');
  const resetsAt = Math.floor((NOW + 90 * MIN) / 1000);
  const full = { ok: true, fiveHour: { usedPercentage: 100, resetsAt }, sevenDay: { usedPercentage: 40, resetsAt: resetsAt + 86400 } };
  const notFull = { ok: true, fiveHour: { usedPercentage: 99, resetsAt } };
  const r = (status, silentMin, extra, usage) => B.usageResetAt(Object.assign({ status, lastOutputAt: NOW - silentMin * MIN }, extra || {}), usage === undefined ? full : usage, NOW, SW);
  eq(r('working', 2), resetsAt * 1000, 'a working pane silent for a minute or more while the 5-hour window is full: its reset time');
  eq(r('working', 0.5), null, 'silent under a minute: not a usage stop yet');
  eq(r('unknown', 25, { staleFrom: 'working' }), resetsAt * 1000, 'a status aged from working into a stale unknown counts as working');
  eq(r('unknown', 25), null, 'an unknown status that was not working: none');
  eq(r('failed', 0), resetsAt * 1000, 'a failed pane in a usage stop: its reset time');
  eq(r('idle', 30), null, 'an idle pane: none');
  eq(r('attention', 30), null, 'a pane waiting on Blue: none (it still needs you)');
  eq(r('working', 30, null, notFull), null, 'no window full: none');
  eq(r('working', 30, null, null), null, 'no usage figures: none');
  eq(B.usageResetAt({ status: 'working', lastOutputAt: NOW - 30 * MIN }, full, NOW, null), null, 'no stall-watch module: none');
  const waiting = B.buildTask(pane('u', 'working', { lastOutputAt: NOW - 25 * MIN, usageResetAt: r('working', 25) }), NOW);
  eq([waiting.state, waiting.stalled, /^Waiting for reset at \d{1,2}:\d\d/.test(waiting.word)], ['working', false, true], '25 silent minutes in a usage stop: Waiting for reset, not Stalled');
  const stalled = B.buildTask(pane('u', 'working', { lastOutputAt: NOW - 25 * MIN, usageResetAt: r('working', 25, null, notFull) }), NOW);
  eq([stalled.state, stalled.stalled], ['needs', true], 'the same pane with no window full is Stalled');
  // The production path: app.js keeps the stall watch's usage read for the brain tab and passes the
  // reset through brainInput (the brain harness drives brainInput itself in Electron).
  const appSrc = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
  assert(/usage = await cc\.usageRead\(\);[\s\S]{0,400}brainUsage = usage && usage\.ok !== false \? usage : null;[\s\S]{0,120}stallWatch\.setUsage\(usage\)/.test(appSrc), 'app.js keeps the stall watch\'s usage read for the brain tab');
  const input = appSrc.slice(appSrc.indexOf('function brainInput('), appSrc.indexOf('function brainOutputParsed('));
  assert(/failedTries: stallWatch \? stallWatch\.failedTries\(id\) : 0/.test(input), 'brainInput passes the stall watch\'s failed tries');
  assert(/recovered: stallWatch \? stallWatch\.recovered\(id\) : false/.test(input), 'brainInput passes the stall watch\'s recovered flag');
  assert(/if \(stallWatch && stallWatch\.noteView\(view\) && stallWatch\.recovered\(view\.paneId\)\) \{ stallWatch\.tick\(\); brainRefreshSoon\(\); \}/.test(appSrc), 'a recovery repaints the pane headers and the brain stage at once');
  assert(/usageResetAt: window\.ccBrainStage\.usageResetAt\(\{ status: s \? s\.state : 'unknown', staleFrom: [^}]*lastOutputAt: t\.brain\.lastOutputAt \},\s*brainUsage, Date\.now\(\), window\.ccStallWatch\)/.test(input), 'brainInput passes the usage reset to the task model');
}

process.stdout.write('\nstored status: a stale unknown keeps the working history, another unknown drops it\n');
{
  const working = B.nextStatus(null, { paneId: 'p', state: 'working' });
  eq(working, { state: 'working', reason: '', staleFrom: '' }, 'first view: stored');
  eq(B.nextStatus(working, { state: 'working' }), null, 'same state: no change');
  const stale = B.nextStatus(working, { state: 'unknown', reason: 'stale' });
  eq(stale.staleFrom, 'working', 'working aged into a stale unknown remembers working');
  eq(B.nextStatus(stale, { state: 'unknown', reason: 'stale' }), null, 'the same stale unknown again: no change');
  const removed = B.nextStatus(stale, { state: 'unknown', reason: 'hook-removed' });
  eq(removed, { state: 'unknown', reason: 'hook-removed', staleFrom: '' }, 'status reporting removed after a stale unknown: a new status that forgets working');
  eq(B.buildTask(pane('pr1', 'unknown', { staleFrom: removed.staleFrom, lastOutputAt: NOW - 30 * MIN }), NOW).stalled, false, 'so a silent pane with reporting removed is not Stalled');
  const attention = B.nextStatus(null, { state: 'attention', reason: 'permission' });
  eq(B.nextStatus(attention, { state: 'attention', reason: 'other' }), null, 'a reason change outside unknown keeps the stored status (its wait time stands)');
  const appSrc = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
  const note = appSrc.slice(appSrc.indexOf('function brainNoteStatus('), appSrc.indexOf('function brainInput('));
  assert(/window\.ccBrainStage\.nextStatus\(brainStatus\.get\(view\.paneId\), view\)/.test(note) && /if \(next\) \{/.test(note), 'app.js stores the pane status through nextStatus');
}

process.stdout.write('\nurgency order and layout: higher = more urgent\n');
{
  const tasks = [
    B.buildTask(pane('a', 'working', { statusSince: NOW - 2 * MIN }), NOW),
    B.buildTask(pane('b', 'attention', { statusSince: NOW - 3 * MIN }), NOW),
    B.buildTask(pane('c', 'turn ended'), NOW),
    B.buildTask(pane('d', 'attention', { statusSince: NOW - 9 * MIN }), NOW),
    B.buildTask(pane('e', 'idle'), NOW),
    B.buildTask(pane('f', 'working', { held: true }), NOW),
  ];
  eq(B.orderTasks(tasks).map((t) => t.id), ['d', 'b', 'f', 'a', 'e', 'c'], 'needs you first (oldest first), then held, working, queued, ended');
  const placed = B.layoutItems(B.stageItems(tasks, 'repo', null));
  const y = (id) => placed.find((p) => p.item.task.id === id).y;
  assert(y('d') === y('b') && y('b') < y('f') && y('f') < y('a') && y('a') < y('e') && y('e') < y('c'), 'each state on its own row, more urgent higher');
  assert(placed.every((p) => p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1), 'every node is on the stage');
  assert(placed.every((p) => p.x < 0.4 || p.x > 0.6), 'the middle stays clear for the shark');
}

process.stdout.write('\nissue #873: every node is drawn inside the stage, and none covers another\n');
{
  const G = B.NODE_GAP;
  eq(G, 8, 'nodes in a row keep an 8-pixel gap');
  // Codex on #883: three 220-pixel nodes in one row of an 800-pixel stage (x 0.06, 0.62 and 0.94).
  const three = B.packRow([{ c: 48, w: 220 }, { c: 496, w: 220 }, { c: 752, w: 220 }], 800, G);
  eq(three, [0, 352, 580], 'three wide nodes in a row: inside the stage and apart (0..220, 352..572, 580..800)');
  eq(B.packRow([{ c: 300, w: 100 }, { c: 500, w: 100 }], 800, G), [250, 450], 'nodes clear of the edges and of each other stay centred where they were');
  eq(B.packRow([{ c: 400, w: 1000 }], 500, G), [0], 'a node wider than the stage starts at its left edge (the CSS caps it at 220 pixels)');
  eq(B.packRow([{ c: NaN, w: 100 }], 500, G), [200], 'no centre: in the middle, never NaN in the style');
  eq(B.packRow([], 500, G), [], 'an empty row');
  // Every row the layout makes, at stage widths from 300 to 1100 pixels and node widths up to the
  // CSS's 220: each node inside the stage, and no two overlapping while the row fits at all.
  const mk = (n, state) => Array.from({ length: n }, (_, i) => B.buildTask(pane(`n${state}${i}`, state), NOW));
  const sets = [mk(2, 'working'), mk(1, 'attention'), mk(3, 'working'), [...mk(4, 'working'), ...mk(4, 'attention')], mk(8, 'working'), [...mk(3, 'idle'), ...mk(2, 'turn ended'), ...mk(3, 'working')]];
  const check = (pack) => {
    const bad = [];
    let checked = 0;
    for (const tasks of sets) {
      const rows = new Map();
      for (const p of B.layoutItems(B.stageItems(tasks, 'repo', null))) { if (!rows.has(p.y)) rows.set(p.y, []); rows.get(p.y).push(p); }
      for (const row of rows.values()) {
        row.sort((x, y) => x.x - y.x);
        for (const W of [300, 526, 800, 1100]) {
          for (const w of [60, 176, 220]) {
            const lefts = pack(row.map((p) => ({ c: p.x * W, w })), W);
            const fits = row.length * w + (row.length - 1) * G <= W;
            lefts.forEach((l, i) => {
              checked += 1;
              if (l < -0.01 || l + w > W + 0.01) bad.push(`${row.length} in a row, node ${i} of width ${w} on ${W}: ${l.toFixed(1)}..${(l + w).toFixed(1)}`);
              if (fits && i && l < lefts[i - 1] + w - 0.01) bad.push(`${row.length} in a row on ${W}, width ${w}: node ${i} overlaps node ${i - 1}`);
              if (!fits && i && !(l > lefts[i - 1] + 0.01)) bad.push(`${row.length} in a row on ${W}, width ${w}: node ${i} lies wholly under node ${i - 1}`);
            });
          }
        }
      }
    }
    return { bad, checked };
  };
  const now = check((items, W) => B.packRow(items, W, G));
  eq(now.checked, 360, 'every node of every row was checked (30 tasks, 4 stage widths, 3 node widths)');
  eq(now.bad, [], 'no node reaches past the stage, none overlaps its neighbour in a row that fits, and in one that does not each starts right of the one before');
  // Review run 3 on #883: a row wider than the stage spreads its overlap evenly, never stacking
  // nodes at the same left (4 x 176 pixels on 526 used to give 0, 0, 166, 350).
  const spread = (n, w, W) => B.packRow(Array.from({ length: n }, (_, k) => { const f = k / (n - 1); return { c: (f < 0.5 ? 0.06 + f * 0.68 : 0.62 + (f - 0.5) * 0.64) * W, w }; }), W, G).map((x) => Math.round(x * 10) / 10);
  eq(spread(4, 176, 526), [0, 116.7, 233.3, 350], 'four 176-pixel nodes on 526: the overlap is spread evenly, each node inside');
  const mixed = B.packRow([{ c: 31.6, w: 60 }, { c: 151, w: 220 }, { c: 382.4, w: 220 }, { c: 494.4, w: 220 }], 526, G);
  assert(mixed.every((l, i) => l >= 0 && l + [60, 220, 220, 220][i] <= 526.01 && (!i || l > mixed[i - 1] + 0.01)), `mixed widths 60, 220, 220, 220 on 526: each left strictly greater than the one before, all inside (${mixed.map((x) => x.toFixed(1)).join(', ')})`);
  assert(mixed[1] >= 60 * 0.4, 'and the narrow first node keeps part of itself uncovered');
  // Review run 5 on #883: any widths from 60 to 220 pixels, 2 to 8 nodes, on 300 to 1100 pixels
  // (a fixed seed, so the check is the same every run).
  let seed = 873;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const rows = [[[220, 220, 220, 60, 220, 60], 526]];
  for (let k = 0; k < 400; k++) { const m = 2 + Math.floor(rnd() * 7); rows.push([Array.from({ length: m }, () => 60 + Math.floor(rnd() * 161)), 300 + Math.floor(rnd() * 801)]); }
  const badRows = [];
  for (const [ws, W] of rows) {
    const ls = B.packRow(ws.map((wi, i) => ({ c: ((i + 0.5) / ws.length) * W, w: wi })), W, G);
    if (!ls.every((l, i) => l >= -0.01 && l + ws[i] <= W + 0.01 && (!i || l > ls[i - 1] + 0.01))) badRows.push(`${ws.join('/')} on ${W}: ${ls.map((x) => x.toFixed(1)).join(', ')}`);
  }
  eq(badRows, [], 'any widths (401 rows, 6 x 220/220/220/60/220/60 on 526 included): each left strictly greater than the one before, every node inside the stage');
  const eight = spread(8, 220, 526);
  assert(eight.every((l, i) => l >= 0 && l + 220 <= 526.01 && (!i || l > eight[i - 1])), `eight 220-pixel nodes on 526: each left strictly greater than the one before, all inside (${eight.join(', ')})`);
  const old = check((items) => items.map((it) => it.c - it.w / 2));
  assert(old.checked === 360 && old.bad.some((x) => /\.\.\d/.test(x) && !/overlaps/.test(x)), `the same check fails on the old centring (${old.bad.length} problems, e.g. ${old.bad[0]})`);
  // The E2E check on #883: a row too wide for the stage narrows its nodes to an equal share instead
  // of overlapping them, so each node's centre is its own.
  eq(B.fitWidth(3, 526, G), 170, 'three nodes on 526 pixels: 170 each ((526 - 2 x 8) / 3)');
  eq(B.fitWidth(4, 526, G), 125, 'four on 526: 125 each, rounded down (125.5)');
  eq(B.fitWidth(1, 300, G), 300, 'one node: the whole stage');
  eq(B.fitWidth(0, 300, G), 300, 'no count reads as one, never a division by zero');
  eq(B.fitWidth(50, 100, G), 0, 'never below zero');
  for (const [n, W] of [[2, 300], [3, 526], [4, 526], [8, 1100], [6, 800]]) {
    const fw = B.fitWidth(n, W, G);
    const ls = B.packRow(Array.from({ length: n }, (_, i) => ({ c: ((i + 0.5) / n) * W, w: fw })), W, G);
    assert(ls.every((l, i) => l >= 0 && l + fw <= W + 0.01 && (!i || l >= ls[i - 1] + fw + G - 0.01)), `${n} nodes narrowed to ${fw} on ${W}: inside the stage and apart (${ls.map((x) => x.toFixed(1)).join(', ')})`);
  }
  const css = require('fs').readFileSync(require('path').join(__dirname, 'styles.css'), 'utf8');
  assert(/\.mk-node \{[^}]*max-width: 220px; overflow: hidden;/.test(css) && /\.mk-node > \* \{ min-width: 0; \}/.test(css), 'a narrowed node clips its own text (no line spills onto a neighbour or catches its clicks)');
  assert(/\.mk-node \{[^}]*width: max-content; max-width: 220px;/.test(css), 'a node is as wide as its label (up to 220 pixels), not squeezed by its place near the right edge');
  assert(/\.mk-node \{[^}]*transition-property: background-color, color, border-color;/.test(css), 'a node never slides when it is packed: only its colours transition, not left or transform (the global button transition would)');
}

process.stdout.write('\nmore than 8 tasks: groups, fan out, no grouping\n');
{
  const many = [];
  for (let i = 0; i < 6; i++) many.push(B.buildTask(pane(`r${i}`, 'working', { repo: 'RepoA' }), NOW));
  for (let i = 0; i < 3; i++) many.push(B.buildTask(pane(`s${i}`, i === 0 ? 'attention' : 'idle', { repo: 'RepoB', role: 'reviewer' }), NOW));
  eq(B.stageItems(many.slice(0, 8), 'repo', null).every((x) => x.type === 'task'), true, '8 tasks: all nodes');
  const g = B.stageItems(many, 'repo', null);
  eq(g.map((x) => [x.type, x.key, x.count, x.state]), [['group', 'RepoB', 3, 'needs'], ['group', 'RepoA', 6, 'working']], '9 tasks: one node per repo, coloured by its most urgent task, most urgent first');
  const fanned = B.stageItems(many, 'repo', 'RepoB');
  eq(fanned.filter((x) => x.type === 'task').map((x) => x.task.id), ['s0', 's1', 's2'], 'clicking a group fans its tasks out');
  eq(B.stageItems(many, 'kind', null).map((x) => x.key), ['reviewer', 'builder'], 'group by kind');
  eq(B.stageItems(many, 'none', null).length, 9, 'no grouping: every task is a node');
}

process.stdout.write('\nCtrl+F: title first, then content; finished tasks are found too\n');
{
  const tasks = [
    B.buildTask(pane('x1', 'working', { title: 'Review #174', lines: ['checking the adapter'] }), NOW),
    B.buildTask(pane('x2', 'working', { title: 'Build adapter', branch: 'claude/s18' }), NOW),
    B.buildTask(pane('x3', 'exited', { title: 'Old adapter task' }), NOW),
  ];
  eq(B.findTasks(tasks, 'adapter').map((t) => t.id), ['x2', 'x3', 'x1'], 'title matches rank above content matches');
  eq(B.findTasks(tasks, 'claude/s18').map((t) => t.id), ['x2'], 'content includes the branch');
  eq(B.findTasks(tasks, 'review adapter').map((t) => t.id), ['x1'], 'every word must match');
  eq(B.findTasks(tasks, '  ').length, 0, 'an empty query finds nothing');
  assert(B.isFindChord({ ctrlKey: true, key: 'f' }) && !B.isFindChord({ ctrlKey: true, shiftKey: true, key: 'F' }) && !B.isFindChord({ key: 'f' }), 'exactly Ctrl+F');
}

process.stdout.write('\ncard keys: only a digit the menu offered, or Esc\n');
{
  const perm = B.buildTask(pane('p1', 'attention', { lines: PERMISSION_LINES }), NOW);
  const sig = B.promptSignature(perm.prompt);
  eq(B.keysForAction('allowOnce', perm, sig), { ok: false, reason: 'allow-in-pane' }, 'Allow once is never sent from the brain tab (approve in the pane)');
  eq(B.keysForAction('deny', perm, sig), { ok: true, keys: '\u001b' }, 'Deny sends Esc');
  eq(B.keysForAction('deny', perm, 'stale'), { ok: false, reason: 'prompt-changed' }, 'a prompt that changed since the card was drawn: refused');
  const q = B.buildTask(pane('q1', 'attention', { lines: QUESTION_LINES }), NOW);
  const qs = B.promptSignature(q.prompt);
  eq(B.keysForAction('answer', q, qs, 'opt-2'), { ok: true, keys: '2' }, 'an answer sends its digit');
  eq(B.keysForAction('answer', q, qs, 'opt-7'), { ok: false, reason: 'bad-answer' }, 'a digit the menu didn\'t offer: refused');
  eq(B.keysForAction('answer', q, qs, '2\r rm -rf'), { ok: false, reason: 'bad-answer' }, 'anything but opt-<digit>: refused');
  const wide = B.buildTask(pane('q2', 'attention', { lines: ['Would you like to proceed?', '❯ 1. Yes, and auto-accept edits', '2. No'] }), NOW);
  eq(B.keysForAction('answer', wide, B.promptSignature(wide.prompt), 'opt-1'), { ok: false, reason: 'allow-in-pane' }, 'a widening "Yes" choice is never sent from a card');
  const wideQ = B.buildTask(pane('q3', 'attention', { lines: ['Pick a mode', '❯ 1. Plan', '  2. Always use plan mode'] }), NOW);
  eq(B.keysForAction('answer', wideQ, B.promptSignature(wideQ.prompt), 'opt-2'), { ok: false, reason: 'widening-option' }, 'a widening choice on a question is never sent');
  eq(B.keysForAction('deny', q, qs), { ok: false, reason: 'not-permission' }, 'Deny only on a permission');
  eq(B.keysForAction('allowOnce', q, qs), { ok: false, reason: 'allow-in-pane' }, 'Allow once is refused on a question too');
  const wrapped = B.buildTask(pane('wr', 'attention', { lines: ['Edit file', 'Do you want to make this edit to', 'src/some/very/long/path.js?', '❯ 1. Yes', '  2. Yes, allow all edits during this session', '  3. No, and tell Claude what to do differently'] }), NOW);
  eq(wrapped.prompt.kind, 'permission', 'a menu that opens with "Yes" is a permission even when its question line wrapped');
  eq(B.keysForAction('answer', wrapped, B.promptSignature(wrapped.prompt), 'opt-1'), { ok: false, reason: 'allow-in-pane' }, 'and its "Yes" is never sent as an answer');
  // #410: an approval menu not worded "Yes" is a permission too, so its approving choice is never sent.
  const notYes = [
    ['Allow this tool to run?', '❯ 1. Allow', '  2. Deny'],
    ['Apply the patch?', '❯ 1. Approve', '  2. Reject'],
    ['Next step', '❯ 1. Proceed', '  2. Cancel'],
    ['Next step', '❯ 1. No, stop here', '  2. Run it'],
    ['Do you want to make this change?', '❯ 1. Go for it', '  2. Not now'],
    ['Trust the files in this folder?', '❯ 1. Trust folder', '  2. Exit'],
    ['Which one?', '❯ 1. Ok', '  2. Later'],
    // The question line alone makes it a permission, whatever the choices say.
    ['Do you want to make this edit?', '❯ 1. Make the edit', '  2. Not now'],
    ['Grant permission to read the notes folder?', '❯ 1. Read it', '  2. Skip'],
  ];
  for (const lines of notYes) {
    const t = B.buildTask(pane('ny', 'attention', { lines }), NOW);
    const ts = B.promptSignature(t.prompt);
    eq(t.prompt.kind, 'permission', `"${lines.slice(1).map((l) => l.trim()).join(' / ')}" is a permission, not a question`);
    for (const o of t.prompt.options) eq(B.keysForAction('answer', t, ts, `opt-${o.n}`), { ok: false, reason: 'allow-in-pane' }, `  and "${o.label}" is never sent as an answer`);
    eq(B.keysForAction('deny', t, ts), { ok: true, keys: '\u001b' }, '  Deny still sends Esc');
  }
  eq(['Yes', 'yes.', 'Allow once', 'Proceed', 'Run it', '  Approve', '✔ Allow', '(Recommended) Allow', '"Yes"', '[ok]'].map(B.approves), [true, true, true, true, true, true, true, true, true, true], 'approves() reads the choice\'s first word');
  eq(['No', 'No, and tell Claude', 'Adapter', 'Port', 'Something else', 'Plan', 'Cancel', 'Yesterday\'s log', 'Runtime only'].map(B.approves), [false, false, false, false, false, false, false, false, false], 'and a refusal or a plain choice doesn\'t approve');
  eq(B.readPrompt(QUESTION_LINES).kind, 'question', 'a plain choice menu is still a question with its answer buttons');
  // #780: a tag in square, curly or angle brackets, or a leading "Word:" or "Word -", can't hide the word.
  eq(['[Recommended] Allow', '[default] Yes', '{recommended} Proceed', '<b>Yes</b>', '<Recommended> Run it', 'Recommended: Yes', 'Default - Allow once', 'Safe \u2014 Continue', '[1] [Recommended] Approve'].map(B.approves), [true, true, true, true, true, true, true, true, true], '#780: tagged approving choices are read as approving');
  eq(['[Recommended] No', '<b>No</b>', 'No - don\'t proceed', 'Note: none', '[a] Adapter', 'Option A uses a port'].map(B.approves), [false, false, false, false, false, false], '#780: and tagged refusals or plain choices still don\'t approve');
  eq(['Re-run the tests', 'Dry-run only', 'Re-apply later', 'Pre-commit hook'].map(B.approves), [false, false, false, false], '#780: a hyphenated first word stays one word, not a "Word -" tag');
  {
    const t = B.buildTask(pane('tag', 'attention', { lines: ['Pick one', '❯ 1. [Recommended] Allow', '  2. No'] }), NOW);
    eq(t.prompt && t.prompt.kind, 'permission', '#780: a menu whose only approving choice is tagged is a permission');
    if (t.prompt) eq(B.keysForAction('answer', t, B.promptSignature(t.prompt), 'opt-1'), { ok: false, reason: 'allow-in-pane' }, '#780: and the tagged choice is never sent from a card');
  }
  const w = B.buildTask(pane('w1', 'working'), NOW);
  eq(B.keysForAction('interrupt', w, ''), { ok: true, keys: '\u001b' }, 'Interrupt sends Esc to a working pane');
  eq(B.keysForAction('interrupt', perm, ''), { ok: false, reason: 'not-working' }, 'Interrupt never on a waiting pane');
  // A long command sends no hook event for about 2 minutes, so pane status ages working into a
  // stale unknown. The control room keeps it Working with a working Interrupt; the brain tab agrees.
  const staleW = B.buildTask(pane('sw1', 'unknown', { staleFrom: 'working', lastOutputAt: NOW - 3 * MIN }), NOW);
  eq([staleW.state, staleW.word, staleW.status, staleW.stalled], ['working', 'Working', 'working', false], 'aged out of working on a long command: still Working, not Status unknown');
  eq(B.keysForAction('interrupt', staleW, ''), { ok: true, keys: '\u001b' }, 'and its Interrupt sends Esc, as the control room\'s does');
  eq(B.focusState(staleW), 'working', 'and its In-focus card keeps the working layout');
  const heldStale = B.buildTask(pane('sw2', 'unknown', { staleFrom: 'working', held: true }), NOW);
  eq(heldStale.state, 'held', 'held by Blue still wins over a stale working');
  eq(B.keysForAction('interrupt', heldStale, ''), { ok: false, reason: 'not-working' }, 'and Interrupt still refuses on a held pane');
  eq(B.buildTask(pane('sw5', 'idle', { staleFrom: 'working' }), NOW).state, 'idle', 'staleFrom alone never makes an idle pane working');
  const plainUnknown = B.buildTask(pane('sw3', 'unknown', { staleFrom: '' }), NOW);
  eq([plainUnknown.state, plainUnknown.word], ['idle', 'Status unknown'], 'an unknown that was never working still says Status unknown');
  eq(B.keysForAction('interrupt', plainUnknown, ''), { ok: false, reason: 'not-working' }, 'and Interrupt still refuses on it');
  const stalledT = B.buildTask(pane('st1', 'working', { lastOutputAt: NOW - 25 * MIN }), NOW);
  eq(B.keysForAction('interrupt', stalledT, ''), { ok: true, keys: '\u001b' }, 'Interrupt works on a stalled task');
  eq(B.focusState(stalledT), 'working', 'a stalled task keeps the working layout (with Interrupt)');
  // #772 review: a pane stalled on failed tries whose turn ended on an error is not running.
  const triedFailed = B.buildTask(pane('tf1', 'failed', { failedTries: 5, lastOutputAt: NOW }), NOW);
  eq(B.focusState(triedFailed), 'question', 'a failed pane stalled on tries shows the needs-you layout, not Working');
  eq(B.keysForAction('interrupt', triedFailed, ''), { ok: false, reason: 'not-working' }, 'and Interrupt sends no Esc to it');
  const triedRunning = B.buildTask(pane('tf2', 'working', { failedTries: 5, lastOutputAt: NOW }), NOW);
  eq([B.focusState(triedRunning), B.keysForAction('interrupt', triedRunning, '')], ['working', { ok: true, keys: '\u001b' }], 'a pane stalled on tries while still working keeps Interrupt');
  eq(B.buildTask(pane('x9', 'weird-state'), NOW).word, 'Status unknown', 'an unrecognised pane status is shown as unknown, not as queued');
  eq(B.keysForAction('allowOnce', w, ''), { ok: false, reason: 'no-prompt' }, 'no prompt: nothing is sent');
  eq(B.keysForAction('allowOnce', null, sig), { ok: false, reason: 'task-gone' }, 'a gone task: refused');
  eq(B.keysForAction('rm', perm, sig), { ok: false, reason: 'unknown-action' }, 'an unknown action: refused');
}

process.stdout.write('\nIn-focus mapping\n');
{
  const perm = B.buildTask(pane('p1', 'attention', { lines: PERMISSION_LINES }), NOW);
  const q = B.buildTask(pane('q1', 'attention', { lines: QUESTION_LINES }), NOW);
  eq([B.focusState(perm), B.focusState(q), B.focusState(B.buildTask(pane('w', 'working'), NOW)), B.focusState(B.buildTask(pane('e', 'turn ended'), NOW))], ['permission', 'question', 'working', 'finished'], 'each task maps to one of the card\'s four states');
  eq(B.focusTask(q, NOW).answers.map((a) => a.id), ['opt-1', 'opt-2', 'opt-3'], 'question answers become opt-<n> ids the card accepts');
  assert(/waiting 5 min · asks Do you want to proceed\?$/.test(B.hoverLine(perm)), 'hover: title · state waiting n min · asks the question');
  // #872: a queued or status-unknown pane is not shown as Working on the In-focus card.
  const idle = B.focusTask(B.buildTask(pane('i1', 'idle'), NOW), NOW);
  eq([idle.state, idle.queued, idle.word], ['working', true, 'Queued'], 'a queued pane: working layout, chip "Queued"');
  const unk = B.focusTask(B.buildTask(pane('u1', 'unknown'), NOW), NOW);
  eq([unk.state, unk.queued, unk.word], ['working', true, 'Status unknown'], 'a status-unknown pane: chip "Status unknown"');
  const odd = B.focusTask(B.buildTask(pane('u2', 'weird-state'), NOW), NOW);
  eq([odd.queued, odd.word], [true, 'Status unknown'], 'an unrecognised status: chip "Status unknown"');
  const reset = B.focusTask(B.buildTask(pane('r1', 'idle', { usageResetAt: NOW + 30 * MIN }), NOW), NOW);
  assert(reset.queued === true && /^Waiting for reset at /.test(reset.word), 'a queued pane waiting for its usage reset: chip "Waiting for reset at ..."');
  const work = B.focusTask(B.buildTask(pane('w2', 'working'), NOW), NOW);
  eq([work.state, work.queued, work.word], ['working', false, ''], 'a working pane still says Working');
  const agedOut = B.focusTask(B.buildTask(pane('sw4', 'unknown', { staleFrom: 'working' }), NOW), NOW);
  eq([agedOut.state, agedOut.queued, agedOut.word], ['working', false, ''], 'a pane aged out of working: the In-focus chip says Working, not Status unknown');
  eq([B.focusTask(perm, NOW).queued, B.focusTask(B.buildTask(pane('e2', 'turn ended'), NOW), NOW).queued], [false, false], 'needs-you and finished tasks are never queued');
}

// ---- DOM ------------------------------------------------------------------------------------------
class Node {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.parentNode = null; this.attrs = {}; this.className = ''; this._text = ''; this.listeners = {}; this.disabled = false; this.style = {}; this.value = ''; this.hidden = false; }
  set textContent(v) { this._text = String(v); for (const c of this.children) c.parentNode = null; this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(_v) { throw new Error('innerHTML used'); }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, ev) { for (const fn of this.listeners[type] || []) fn(ev || { preventDefault() {} }); }
  click() { if (!this.disabled) this.fire('click'); } // like el.click() from code: not trusted
  userClick() { if (!this.disabled) this.fire('click', { isTrusted: true, type: 'click', preventDefault() {} }); } // Blue's own click
  focus() { this.focused = true; }
  get scrollHeight() { return this.children.length * 20; } // a stand-in height: 20 px a child
  select() {}
  all(pred, out) { out = out || []; for (const c of this.children) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
  querySelectorAll(sel) { const m = /^\.([\w-]+)$/.exec(sel); return m ? this.all((n) => n.className.split(' ').includes(m[1])) : []; }
  querySelector(sel) { const m = /^\[data-task="([^"]*)"\]$/.exec(sel); return m ? (this.all((n) => n.attrs['data-task'] === m[1])[0] || null) : null; }
}
const doc = { createElement: (tag) => new Node(tag), createElementNS: (_ns, tag) => new Node(tag) };
const byId = (root, id) => root.all((n) => n.attrs.id === id)[0] || null;
const byAttr = (root, k, v) => root.all((n) => n.attrs[k] === v);

process.stdout.write('\nDOM: mount, nodes, cards, In focus, keys reach the pane\n');
{
  const host = new Node('div');
  const sent = [];
  const opened = [];
  const logs = [];
  let clock = NOW;
  // The panes as they are "now": readPane reads this at every click, update() only when pushed.
  const live = {
    pty1: pane('pty1', 'attention', { title: 'Run tests', lines: PERMISSION_LINES, statusSince: NOW - 7 * MIN }),
    pty2: pane('pty2', 'attention', { title: 'Pick a store', lines: QUESTION_LINES }),
    pty3: pane('pty3', 'working', { title: 'Build the stage' }),
  };
  const stage = B.createBrainStage({
    doc, host, log: (l) => logs.push(l), now: () => clock, inFocus: F,
    readPane: (id) => live[id] || null,
    onKeys: (id, keys) => { sent.push([id, keys]); return Promise.resolve({ ok: true }); },
    onOpenPane: (id) => opened.push(id),
  });
  const push = () => stage.update(Object.values(live));
  const status = () => byId(host, 'makoStageFindStatus').textContent;
  const cardOf = (kind) => host.all((n) => n.tagName === 'ARTICLE' && n.attrs['data-kind'] === kind)[0];
  assert(byId(host, 'makoStage') && byId(host, 'makoConvo') && byId(host, 'makoBrainRight') && byId(host, 'makoFlowStrip'), 'stage, conversation, right panel and work-flow strip are mounted');
  assert(host.textContent.includes('No live tasks'), 'no panes: the stage says so, never an empty box');
  const send = byId(host, 'makoMessageSend');
  assert(send.disabled === true && /S51/.test(send.getAttribute('title')), 'Send is disabled with its reason until the conductor (S51)');

  push();
  eq(byAttr(host, 'data-task', 'pty3').filter((n) => n.className.includes('mk-node')).length, 1, 'one node per live pane');
  {
    // With no layout (this fake DOM has no sizes) the CSS centring stands: each node on its point.
    const drawn = host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task']);
    assert(drawn.length > 0 && drawn.every((n) => /%$/.test(n.style.left) && /%$/.test(n.style.top) && n.style.transform === undefined),
      'issue #873: with no measured stage, every node keeps its point and the CSS centring');
  }
  eq(byId(host, 'makoStageCounts').textContent, 'Waiting on you 2 · On agents 1 · Ready 0', 'the counts line');
  const lineKinds = byId(host, 'makoStageLines').children.map((l) => l.attrs['data-line']).sort();
  eq(lineKinds, ['needs', 'needs', 'working'], 'a line from the shark to every node that isn\'t queued');
  assert(byId(host, 'makoStageLines').children.filter((l) => l.attrs['data-line'] === 'needs').every((l) => /mk-line-waiting/.test(l.attrs.class)), 'waiting on Blue: the dashed red line');
  const permCard = cardOf('permission');
  assert(permCard && permCard.className.includes('mk-card-permission'), 'a permission prompt always shows as a red card');
  assert(permCard && permCard.textContent.includes(F.PERMISSION_LINE), 'with "Mako never answers this for you"');
  assert(permCard && permCard.textContent.includes('npm test'), 'and the command it would allow, as plain text');
  eq(permCard.all((n) => n.attrs['data-action'] === 'allowOnce').length, 0, 'the permission card has no Allow once (approve in the pane)');
  assert(permCard.all((n) => n.attrs['data-allow'] === 'in-pane').length === 1, 'it says to open the pane to allow it');
  const denyBtn = permCard.all((n) => n.attrs['data-action'] === 'deny')[0];
  // S81: a synthetic click (code, an IPC message, a dispatch call) never answers a permission card.
  denyBtn.click();
  denyBtn.fire('click', { isTrusted: false, type: 'click' });
  eq(sent, [], 'a synthetic Deny click sends nothing (only Blue\'s own click answers a permission card)');
  assert(/^Not sent: not-blue/.test(status()), 'and says why, never silent');
  assert(logs.some((l) => /REFUSED: .*not-blue/.test(l)), 'and logs the refusal');
  denyBtn.userClick();
  await_(() => {
    eq(sent, [['pty1', '\u001b']], 'Deny on the card reaches the pane as Esc');
    assert(/^Key sent to Run tests; check that it moved on/.test(status()), 'the notice says the key was sent, not that the pane moved on');
    denyBtn.userClick();
  }, () => {
    eq(sent.length, 1, 'a second click on the same prompt sends nothing');
    assert(/^Not sent: already-answered/.test(status()), 'and says it was already answered');
    const qCard = cardOf('question');
    assert(qCard.all((n) => n.attrs['data-answer']).every((b) => !/mk-btn-primary/.test(b.className)), 'no question answer is styled as Mako\'s recommendation');
    // #716: a question card's answer also acts only on Blue's own click.
    const opt2 = qCard.all((n) => n.attrs['data-answer'] === 'opt-2')[0];
    opt2.click();
    opt2.fire('click', { isTrusted: false, type: 'click' });
    opt2.fire('click', { isTrusted: true }); // #714: a trusted event with no type is not a click
    opt2.fire('click', { isTrusted: true, type: 'keydown' });
    assert(/^Not sent: not-blue/.test(status()), 'and says why, never silent');
  }, () => {
    // Checked a step later: a click that got through would reach onKeys only after a microtask.
    eq(sent.length, 1, 'a synthetic, untyped or non-click answer on a question card sends nothing');
    cardOf('question').all((n) => n.attrs['data-answer'] === 'opt-2')[0].userClick();
  }, () => {
    assert(!/already-answered/.test(status()), 'Blue\'s own click is the one that answers (nothing was spent before it)');
    eq(sent[1], ['pty2', '2'], 'a question card answer reaches the pane as its digit');
    cardOf('question').all((n) => n.attrs['data-action'] === 'openPane')[0].click();
    eq(opened, ['pty2'], 'Open pane opens that pane');

    // The pane moves on to another permission request; the stage hasn't refreshed yet.
    live.pty1 = pane('pty1', 'attention', { title: 'Run tests', statusSince: NOW - 2 * MIN, lines: PERMISSION_LINES.map((l) => l.replace(/npm test/g, 'rm -rf build')) });
    cardOf('permission').all((n) => n.attrs['data-action'] === 'deny')[0].userClick();
  }, () => {
    eq(sent.length, 2, 'a stale card\'s Deny sends nothing: the click is checked against the pane now');
    assert(/^Not sent: prompt-changed/.test(status()), 'and says the prompt changed');
    push();
    assert(cardOf('permission').textContent.includes('rm -rf build'), 'after the refresh the card shows the new command');
    // Node click opens In focus with the permission layout and wired buttons.
    host.all((n) => n.className.includes('mk-node') && n.attrs['data-task'] === 'pty1')[0].click();
    const card = byId(host, 'makoBrainRight').children[0];
    eq(card && card.getAttribute('data-state'), 'permission', 'a click on a node opens the In-focus card in its state');
    const deny = card.all((n) => n.attrs['data-action'] === 'deny')[0];
    assert(deny && deny.disabled === false, 'Deny is wired on the In-focus card');
    deny.click();
    eq(sent.length, 2, 'a synthetic Deny on the In-focus card sends nothing');
    assert(/^Not sent: not-blue/.test(status()), 'and says why');
    deny.userClick();
  }, () => {
    eq(sent[2], ['pty1', '\u001b'], 'Deny on the In-focus card reaches the pane as Esc');

    // Back to Right now
    const card = byId(host, 'makoBrainRight').children[0];
    card.all((n) => n.attrs['data-action'] === 'backToRightNow')[0].click();
    assert(byId(host, 'makoRightNow') !== null, 'Back to Right now shows the counts');
    // S84: the brief's and summary's states in Right now.
    assert(byId(host, 'makoRightNowDaily').textContent.includes('state not read yet'), 'Right now names an unread job state');
    eq(stage.setDaily([{ text: 'Morning brief 07:30, 2026-12-18: done at 07:30.', error: false }, { text: 'Evening summary 22:00, 2026-12-17: failed (vault-write: EBUSY).', error: true }]), true, 'setDaily takes the state lines');
    const daily = byId(host, 'makoRightNowDaily');
    assert(daily.textContent.includes('done at 07:30') && daily.textContent.includes('failed (vault-write: EBUSY)'), 'Right now shows both jobs');
    assert(daily.children[1].className.includes('mk-shark-error'), 'a failed job is shown as an error');
    eq(stage.setDaily([{ text: 'x' }]), false, 'malformed lines are refused');
    assert(byId(host, 'makoRightNowDaily').textContent.includes('daily-malformed'), 'and shown as an error, never dropped');
    eq(stage.setDaily('nope'), false, 'a non-list is refused');

    // S18: the brief's own words and this week's merges in Right now.
    assert(byId(host, 'makoRightBrief').textContent.includes('not read yet'), 'before a read, the brief says it is not read yet');
    assert(byId(host, 'makoRightMerges').textContent.includes('not read yet'), 'and so do the merges');
    assert(!byId(host, 'makoBrainRight').textContent.includes('S62'), 'the out-of-date "history data (S62)" line is gone');
    const rest = Array.from({ length: 6 }, (_, i) => `Rest line ${i + 1}`);
    const merges = Array.from({ length: 7 }, (_, i) => ({ number: 760 - i, title: `Merge ${i + 1}`, session: null, mergedAt: new Date(NOW - i * 3600000).toISOString() }));
    const rightData = {
      ok: true,
      brief: { state: 'ok', date: '2026-12-18', head: ['Merge #741 first: it is marked ready.', 'Usage: 41% of the week.', 'Merged overnight'], rest, cut: 2 },
      merges: { ok: true, total: 7, items: merges, since: new Date(NOW - 7 * 86400000).toISOString(), sources: { git: { ok: true, at: new Date(NOW).toISOString(), reason: null }, github: { ok: false, at: null, reason: 'rate-limited' } } },
    };
    eq(stage.setRight(rightData), true, 'setRight takes brain-right.js\'s answer');
    let brief = byId(host, 'makoRightBrief');
    assert(brief.textContent.includes('Merge #741 first') && brief.textContent.includes('Usage: 41%'), 'the brief\'s own first lines show');
    assert(!brief.textContent.includes('Rest line 1'), 'the rest is folded');
    const briefMore = byId(host, 'makoBriefMore');
    eq(briefMore.textContent, 'Show the whole brief (8 more lines)', 'one button names how much more there is');
    briefMore.click();
    brief = byId(host, 'makoRightBrief');
    assert(brief.textContent.includes('Rest line 6') && brief.textContent.includes('and 2 more lines in the note itself'), 'one click shows the rest, and names what was cut');
    eq(byId(host, 'makoBriefMore').getAttribute('aria-expanded'), 'true', 'the button says it is open');
    // S18 (brief 4.1 item 5): "Saved to your vault · Read it aloud". This stage has no voice path.
    assert(byId(host, 'makoBriefSaved').textContent.includes('Saved to your vault (Mako/Briefs/2026-12-18.md)'), 'the brief names the vault note it was read from');
    const aloudOff = byId(host, 'makoBriefAloud');
    assert(aloudOff && aloudOff.disabled === true && /isn't connected/.test(aloudOff.getAttribute('title')), 'with no voice path, Read it aloud is off and says why');
    {
      const said = [];
      const logsA = [];
      let speakAs = 'ok';
      const hostA = new Node('div');
      const sA = B.createBrainStage({
        doc, host: hostA, now: () => NOW, inFocus: F, log: (l) => logsA.push(l), onKeys: () => ({ ok: true }), onOpenPane: () => {},
        onSpeak: (text) => {
          said.push(text);
          if (speakAs === 'throw') throw new Error('voice-engine-starting');
          if (speakAs === 'odd') throw new Error('Something <odd> happened');
          if (speakAs === 'reject') return Promise.reject(new Error('voice-engine-failed'));
          return Promise.resolve();
        },
      });
      eq(sA.setRight(rightData), true, 'a stage with a voice path takes the same answer');
      {
        // Stop beside a live read, and a brief with no folded rest and one line cut.
        const hostS = new Node('div');
        const saidS = [];
        let stops = 0;
        let late = null;
        const sS = B.createBrainStage({ doc, host: hostS, now: () => NOW, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {},
          onSpeak: (t) => { saidS.push(t); return new Promise((res, rej) => { late = rej; }); }, onStopSpeak: () => { stops += 1; } });
        sS.setRight({ ok: true, brief: { state: 'ok', date: '2026-12-18', head: ['Only line.'], rest: [], cut: 1 }, merges: rightData.merges });
        byId(hostS, 'makoBriefAloud').click();
        eq(saidS[0], 'Morning brief, 2026-12-18.\n\nOnly line.\n\nAnd 1 more line in the note itself.', 'a brief with no folded rest reads its lines, and one cut line in the singular');
        const lateFirst = late;
        byId(hostS, 'makoBriefAloud').click();
        lateFirst(new Error('voice-engine-failed'));
        byId(hostS, 'makoBriefAloudStop').click();
        eq(stops, 1, 'Stop beside the read stops the voice');
        assert(!byId(hostS, 'makoBriefAloudStop') && !byId(hostS, 'makoBriefAloudState'), 'and the read is no longer shown as live');
        await_(() => { assert(!byId(hostS, 'makoBriefAloudNote'), 'an older read\'s late failure does not mark the newer read failed'); });
      }
      {
        // A pane's read replaces the brief's: speak() settles with no status, and what follows isn't ours.
        const hostR = new Node('div');
        const logsR = [];
        let settle = null, stopFails = true;
        const sR = B.createBrainStage({ doc, host: hostR, now: () => NOW, inFocus: F, log: (l) => logsR.push(l), onKeys: () => ({ ok: true }), onOpenPane: () => {},
          onSpeak: () => ({ then: (ok) => { settle = ok; } }), onStopSpeak: () => { if (stopFails) throw new Error('Audio <gone>'); } });
        sR.setRight(rightData);
        byId(hostR, 'makoBriefAloud').click();
        sR.setVoice({ state: 'speaking' });
        byId(hostR, 'makoBriefAloudStop').click();
        assert(byId(hostR, 'makoBriefAloudNote').textContent.startsWith('The voice did not stop (speak-failed)') && byId(hostR, 'makoBriefAloudStop'), 'a Stop that fails says so and stays, to try again');
        assert(logsR.some((l) => l.includes('did not stop (speak-failed): Audio <gone>')), 'and the log has the cause');
        settle();
        assert(!byId(hostR, 'makoBriefAloudStop') && !byId(hostR, 'makoBriefAloudState'), 'a read another one replaced is no longer shown as the brief\'s');
        eq(sR.setVoice({ state: 'error', detail: 'the pane\'s read' }), false, 'and that other read\'s failure is not called the brief\'s');
        stopFails = false;
        byId(hostR, 'makoBriefAloud').click();
        byId(hostR, 'makoBriefAloudStop').click();
        assert(!byId(hostR, 'makoBriefAloudNote') && !byId(hostR, 'makoBriefAloudStop'), 'a Stop that works clears both');
      }
      const btnA = () => byId(hostA, 'makoBriefAloud');
      eq([btnA().disabled, btnA().textContent], [false, 'Read it aloud'], 'with a voice path the button is on');
      btnA().click();
      eq(said.length, 1, 'one click reads once');
      const words = said[0].split('\n\n');
      eq(words[0], 'Morning brief, 2026-12-18.', 'it starts with what and which day');
      eq(words.slice(1, 4), rightData.brief.head, 'then the first lines, in order');
      eq(words.slice(4, 10), rest, 'then the folded rest, though the brief is folded');
      eq(words[10], 'And 2 more lines in the note itself.', 'and it names the lines the panel did not read, not guessed');
      eq(words.length, 11, 'and nothing else');
      assert(!byId(hostA, 'makoBriefAloudNote'), 'a read that started shows no error');
      speakAs = 'throw';
      btnA().click();
      const note = byId(hostA, 'makoBriefAloudNote');
      assert(note && note.className.includes('mk-shark-error') && note.textContent.includes('Not read aloud (voice-engine-starting)'), 'a voice engine that has not started is said under the button');
      eq(note.getAttribute('role'), 'alert', 'as an alert, so a screen reader says it too (ECC accessibility: live updates)');
      sA.setRight(JSON.parse(JSON.stringify(Object.assign({}, rightData, { merges: Object.assign({}, rightData.merges, { total: 7 }) }))));
      sA.setDaily([{ text: 'Morning brief 07:30: done.', error: false }]);
      assert(byId(hostA, 'makoBriefAloudNote') && byId(hostA, 'makoBriefAloudNote').getAttribute('role') === null, 'a later redraw keeps the note but does not announce it again');
      assert(logsA.some((l) => l.includes('REFUSED: the brief was not read aloud (voice-engine-starting)')), 'and logged');
      speakAs = 'odd';
      btnA().click();
      assert(byId(hostA, 'makoBriefAloudNote').textContent.includes('(speak-failed)'), 'an error message that is not a plain reason is shown as speak-failed, never quoted');
      speakAs = 'ok';
      btnA().click();
      assert(!byId(hostA, 'makoBriefAloudNote'), 'the next read that starts clears the error');
      // tts.js reports a failure after the start only through its status (setVoice from app.js).
      eq(byId(hostA, 'makoBriefAloudState').textContent, 'Starting the voice.', 'a read that started says so under the button');
      eq(sA.setVoice({ state: 'loading', detail: 'English' }), true, 'the voice status of this tab\'s read is taken');
      assert(byId(hostA, 'makoBriefAloudState').textContent.startsWith('Loading the voice model'), 'loading the model is said');
      sA.setVoice({ state: 'speaking', detail: 'English' });
      eq(byId(hostA, 'makoBriefAloudState').textContent, 'Reading aloud.', 'and speaking');
      sA.setVoice({ state: 'error', detail: 'could not load the voice model: boom' });
      const vnote = byId(hostA, 'makoBriefAloudNote');
      assert(vnote && vnote.textContent.includes('Not read aloud (voice-failed)') && vnote.getAttribute('role') === 'alert', 'a voice failure after the start is said under the button, as an alert');
      assert(logsA.some((l) => l.includes('(voice-failed): could not load the voice model: boom')), 'and logged with the engine\'s own words');
      assert(!byId(hostA, 'makoBriefAloudState') && !byId(hostA, 'makoBriefAloudStop'), 'a failed read shows no state line and no Stop');
      eq(sA.setVoice({ state: 'error', detail: 'a pane\'s read' }), false, 'a status with no read of this tab\'s live is not taken');
      btnA().click();
      sA.setVoice({ state: 'speaking' });
      sA.setVoice({ state: 'idle' });
      assert(!byId(hostA, 'makoBriefAloudState') && !byId(hostA, 'makoBriefAloudNote'), 'a read that ends leaves no state line and no error');
      eq(sA.setVoice({ state: 'error', detail: 'later' }), false, 'and a status after it is not this tab\'s');
      btnA().click();
      const stopA = byId(hostA, 'makoBriefAloudStop');
      assert(stopA && stopA.disabled === true && /voice controls/.test(stopA.getAttribute('title')), 'with no stop path, Stop is off and says where Stop is');
      // A later failure of the newest read is said too (an older read's is ignored: the Stop block above).
      sA.setVoice({ state: 'idle' });
      speakAs = 'reject';
      btnA().click();
      // The rejection lands after this step; a step queued now runs once it has.
      await_(() => {
        assert(byId(hostA, 'makoBriefAloudNote') && byId(hostA, 'makoBriefAloudNote').textContent.includes('(voice-engine-failed)'), 'a read that fails later is said too');
        assert(logsA.some((l) => l.includes('REFUSED: the brief was not read aloud (voice-engine-failed)')), 'and logged');
        eq(sA.setRight({ ok: true, brief: { state: 'none', days: 7 }, merges: rightData.merges }), true, 'no brief');
        assert(!byId(hostA, 'makoBriefAloud') && !byId(hostA, 'makoBriefSaved'), 'with no brief there is nothing to read aloud');
      });
    }
    {
      // app.js wires the brain tab's voice path to tts.js, and refuses by name before it has loaded.
      const appSrc = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
      const start = appSrc.slice(appSrc.indexOf('function startBrainStage'), appSrc.indexOf('function startBrainStage') + 6000);
      assert(/onSpeak: \(text\) => brainReadAloud\(text\),/.test(start) && /onStopSpeak: \(\) => brainReadAloudStop\(\),/.test(start), 'startBrainStage passes onSpeak and onStopSpeak');
      const readFn = appSrc.slice(appSrc.indexOf('function brainReadAloud(text)'), appSrc.indexOf('function brainReadAloudStop()') + 200);
      assert(/throw new Error\(m && m\.phase === 'failed' \? 'voice-engine-failed' : 'voice-engine-starting'\)[\s\S]{0,80}?return window\.ccTTS\.speak\(text\);/.test(readFn), 'brainReadAloud: refused by name until the voice engine loads, then window.ccTTS.speak');
      assert(/function brainReadAloudStop\(\) \{[\s\S]{0,120}?window\.ccTTS\.stop\(\);/.test(readFn), 'brainReadAloudStop: window.ccTTS.stop');
      assert(/tts\.onStatus\([\s\S]{0,900}?try \{ brainStage\.setVoice\(\{ state: st, detail \}\); \}\s+catch \(err\)[\s\S]{0,200}?sharkVoiceStatus\(st\);/.test(appSrc), 'the voice status reaches the brain tab (setVoice), and a failed redraw never keeps it from the shark');
    }
    // Codex P2 on b507ce0: a redraw keeps where Blue had scrolled the open brief and the panel.
    byId(host, 'makoBriefRest').scrollTop = 120;
    byId(host, 'makoBrainRight').scrollTop = 40;
    const later = JSON.parse(JSON.stringify(rightData));
    later.merges.sources.git.at = new Date(NOW + 60000).toISOString();
    eq(stage.setRight(later), true, 'a later read (a new git time) redraws the panel');
    eq([byId(host, 'makoBriefRest').scrollTop, byId(host, 'makoBrainRight').scrollTop], [120, 40], 'a redraw keeps the open brief\'s and the panel\'s scroll positions');
    let list = byId(host, 'makoRightMergeList');
    eq(list.children.length, 5, 'five merges show at first');
    assert(list.children[0].textContent.startsWith('#760 Merge 1'), 'newest first');
    assert(byId(host, 'makoRightMerges').textContent.includes('7 merged in the last 7 days'), 'the week\'s count shows');
    byId(host, 'makoMergesMore').click();
    eq(byId(host, 'makoRightMergeList').children.length, 7, 'Show all lists the whole week');
    const failed = byId(host, 'makoRightMerges').all((n) => n.attrs['data-source'] === 'github')[0];
    assert(failed && failed.className.includes('mk-shark-error') && failed.textContent.includes('rate-limited'), 'a source that could not be read is named, with its reason');
    eq(stage.setRight({ ok: true, brief: { state: 'ok', date: 'today', head: [], rest: [], cut: 0 }, merges: rightData.merges }), false, 'a malformed answer is refused');
    assert(byId(host, 'makoRightBrief').textContent.includes('right-malformed') && byId(host, 'makoRightMerges').textContent.includes('right-malformed'), 'and shown as an error in both sections');
    eq(stage.setRight({ ok: true, brief: { state: 'none', days: 7 }, merges: { ok: false, reason: 'merge-history-invalid', total: 0, items: [], sources: {} } }), true, 'no brief and a damaged store are valid answers');
    assert(byId(host, 'makoRightBrief').textContent.includes('No morning brief'), 'no brief says so');
    assert(byId(host, 'makoRightMerges').textContent.includes('could not be listed (merge-history-invalid)'), 'a damaged store is named');
    const empty = (sources) => ({ ok: true, brief: { state: 'none', days: 7 }, merges: { ok: true, total: 0, items: [], sources } });
    stage.setRight(empty({ git: { ok: false, at: null, reason: 'git-failed (128)' }, github: { ok: false, at: null, reason: 'network-error' } }));
    assert(byId(host, 'makoRightMerges').textContent.includes('No merges known: neither source could be read yet.'), 'an empty list with no source read says so, not "nothing merged"');
    stage.setRight(empty({ git: { ok: true, at: new Date(NOW).toISOString(), reason: null }, github: { ok: null, at: null, reason: null } }));
    const m2 = byId(host, 'makoRightMerges');
    assert(m2.textContent.includes('Nothing merged in the last 7 days.') && m2.textContent.includes('(git): read '), 'with a source read, an empty week is "nothing merged", and the source says when it was read');

    // S18: the work-flow strip's Inbox is the plan's rows ready to start (brief 4.1 item 4).
    const inboxItem = () => byId(host, 'makoFlowStrip').all((n) => n.attrs['data-flow'] === 'inbox')[0];
    const inboxCount = () => inboxItem().all((n) => n.className.includes('mk-numeral'))[0].textContent;
    const inboxNote = () => byId(host, 'makoInboxNote');
    assert(inboxNote().textContent === 'Plan not read' && inboxCount() === '–', 'an answer without the plan shows "not read" and no count, never 0');
    assert(!inboxNote().className.includes('mk-shark-error'), 'and that is not shown as a failure');
    const withPlan = (plan) => Object.assign(empty({ git: { ok: true, at: new Date(NOW).toISOString(), reason: null } }), { plan });
    const six = ['S24', 'S89', 'S90', 'S98', 'S101', 'S102', 'S103'].map((id) => ({ id, title: `Row ${id}` }));
    eq(stage.setRight(withPlan({ ok: true, at: new Date(NOW).toISOString(), asOf: new Date(NOW - 3 * 3600000).toISOString(), total: 9, items: six })), true, 'the plan\'s ready rows are taken');
    eq(inboxCount(), '9', 'Inbox counts the ready rows, not idle panes');
    eq(inboxNote().textContent, 'Ready to start: S24, S89, S90, S98, S101, S102 and 3 more', 'the first six are named, the rest counted');
    const agePart = /^Read from this PC's copy of main, whose newest change is from 3 hours ago \([^\n]+\)\.\n/;
    assert(agePart.test(inboxItem().getAttribute('title')), `the hover says how old the plan is (got ${JSON.stringify(inboxItem().getAttribute('title').split('\n')[0])})`);
    eq(inboxItem().getAttribute('title').replace(agePart, ''), six.map((it) => `${it.id}: Row ${it.id}`).join('\n') + '\nand 2 more', 'every listed row\'s title is one hover away, and the unlisted ones are counted');
    eq(stage.setRight(withPlan({ ok: true, at: new Date(NOW).toISOString(), total: 0, items: [] })), true, 'an empty inbox is a valid answer');
    eq([inboxCount(), inboxNote().textContent, inboxItem().getAttribute('title')], ['0', 'No plan row is ready to start', 'When this copy of the plan is from could not be read.'], 'and says so, with no stale hover; an unread age is said, not guessed');
    stage.setRight(withPlan({ ok: true, at: new Date(NOW).toISOString(), asOf: new Date(NOW - 3 * 86400000).toISOString(), total: 1, items: [{ id: 'S24', title: 'Watcher' }] }));
    eq(inboxNote().textContent, 'Ready to start: S24 (this PC\'s newest change on main: 3 days ago)', 'a copy of main more than a day old says so under the count');
    eq(stage.setRight(withPlan({ ok: false, at: null, total: 0, items: [], reason: 'plan-unreadable (unknown status "MAYBE")' })), true, 'a failed plan read is a valid answer');
    assert(inboxCount() === '–' && inboxNote().textContent === 'Plan not read (plan-unreadable (unknown status "MAYBE"))' && inboxNote().className.includes('mk-shark-error'), 'and is named as a failure, with its reason');
    stage.setRight(withPlan({ ok: true, at: null, total: 1, items: [{ id: 'X1', title: 'bad' }] }));
    assert(inboxNote().textContent.includes('plan-malformed') && inboxNote().className.includes('mk-shark-error') && inboxCount() === '–', 'a row ID that is not Sxx is named as a malformed plan, in the error colour');
    assert(byId(host, 'makoRightMerges').textContent.includes('Nothing merged'), 'and the merges it came with still show');
    for (const [bad, label] of [[{ ok: true, at: null, total: 0, items: [{ id: 'S01', title: 'x' }] }, 'more rows listed than counted'], [{ ok: true, at: null, total: 1, items: [{ id: 'S01', title: '' }] }, 'a row with no title'], ['nope', 'a plan that is not an object']]) {
      stage.setRight(withPlan(bad));
      eq(stage.state().right.plan.reason, 'plan-malformed', `${label} is refused as a malformed plan`);
    }
    stage.setRight(withPlan({ ok: false, at: null, total: 0, items: [], reason: '' }));
    assert(inboxNote().textContent.includes('plan-reason-unreadable') && inboxNote().className.includes('mk-shark-error'), 'a failure with an unreadable reason still shows as a failure');
    stage.setRight(empty({}));
    eq(stage.state().right.plan.reason, 'plan-not-read', 'an answer with no plan resets it to "not read"');
    // app.js's own refusal (brainRightRefresh's refused(): no plan, the same error in the brief and merges).
    stage.setRight({ ok: true, brief: { state: 'error', reason: 'read-failed: Error', detail: '' }, merges: { ok: false, reason: 'read-failed: Error', total: 0, items: [], sources: {} } });
    assert(inboxNote().textContent === 'Plan not read (read-failed: Error)' && inboxNote().className.includes('mk-shark-error'), 'a failed read of the whole panel is named in the Inbox too, in the error colour');
    eq(B.inboxWords({ ok: true, total: 2, items: [{ id: 'S02', title: 'Two' }, { id: 'S04', title: 'Four' }] }), { count: '2', note: 'Ready to start: S02, S04', error: false, title: 'When this copy of the plan is from could not be read.\nS02: Two\nS04: Four' }, 'inboxWords: a short list is named whole');
    // S18, brief 4.1 item 7: the Runner line, whether the agent account is pushing.
    const runnerText = () => byId(host, 'makoRightRunner').textContent;
    const runnerLine = (key) => byId(host, 'makoRightRunner').all((n) => n.attrs['data-runner'] === key)[0];
    assert(runnerText().includes('Runner: not read yet.'), 'before a read with its numbers, the Runner line says it is not read yet');
    eq(String(byId(host, 'makoRightRunner').tagName).toLowerCase(), 'ul', 'the Runner line is a plain list');
    assert(byId(host, 'makoRightRunner').className === 'mk-right-list', 'one sentence per row, not the two-column grid that cuts sentences');
    const iso = (ms) => new Date(ms).toISOString();
    const withRunner = (runner) => Object.assign({}, empty({}), { runner });
    const good = { ok: true, at: iso(NOW - 60000), reason: null, lastPushAt: iso(NOW - 12 * 60000), lastPushBranch: 'claude/s18-runner-line', pushesLastHour: 3, hourCounted: true, lookedBackTo: iso(NOW - 3 * 3600000) };
    eq(stage.setRight(withRunner(good)), true, 'setRight takes the Runner line');
    eq(runnerLine('last').textContent, 'Last agent push 12 minutes ago (claude/s18-runner-line)', 'the last agent push, how long ago and its branch');
    assert(!runnerLine('last').className.includes('mk-shark-error'), 'a recent push is not an error');
    eq(runnerLine('hour').textContent, '3 agent pushes in the last hour', 'the hour\'s pushes');
    assert(/^GitHub: read /.test(runnerLine('source').textContent), 'and when GitHub was read');
    stage.setRight(withRunner(Object.assign({}, good, { pushesLastHour: 100, hourCounted: false })));
    assert(runnerLine('hour').textContent.startsWith('100 or more agent pushes'), 'a count from a page that did not reach an hour back is a floor');
    stage.setRight(withRunner(Object.assign({}, good, { lastPushAt: iso(NOW - 3 * 3600000), pushesLastHour: 0 })));
    eq(runnerLine('last').textContent, 'Last agent push 3 hours ago (claude/s18-runner-line): the workers may be paused or out of usage.', 'a push over 2 hours old warns');
    assert(runnerLine('last').className.includes('mk-shark-error'), 'in the error colour');
    stage.setRight(withRunner(Object.assign({}, good, { lastPushAt: null, lastPushBranch: null, pushesLastHour: 0 })));
    assert(/^No agent push in GitHub's activity list since .+: the workers may be paused or out of usage\.$/.test(runnerLine('last').textContent) && runnerLine('last').className.includes('mk-shark-error'), 'no push on the page warns, and says how far back it looked');
    // A full page of recent events with no push among them: not a warning, it says how far it looked.
    stage.setRight(withRunner(Object.assign({}, good, { lastPushAt: null, lastPushBranch: null, pushesLastHour: 0, hourCounted: false, wholePage: false, lookedBackTo: iso(NOW - 10 * 60000) })));
    assert(/\(the page reaches only that far\)$/.test(runnerLine('last').textContent) && !runnerLine('last').className.includes('mk-shark-error'), 'no push on a page that reaches only 10 minutes back is not a warning');
    stage.setRight(withRunner(Object.assign({}, good, { lastPushAt: null, lastPushBranch: null, pushesLastHour: 0, wholePage: true, lookedBackTo: iso(NOW - 10 * 60000) })));
    assert(runnerLine('last').className.includes('mk-shark-error'), 'but a page holding the whole day, with no push, warns');
    // After 3 hours of failed reads, the old push is not blamed on the workers.
    stage.setRight(withRunner(Object.assign({}, good, { ok: false, reason: 'rate-limited', lastPushAt: iso(NOW - 3 * 3600000) })));
    assert(!/may be paused/.test(runnerText()) && /as of the last read/.test(runnerLine('last').textContent) && !runnerLine('last').className.includes('mk-shark-error'), 'a failed read gives the read failure as the only cause');
    assert(/in the last hour \(as of the last read, /.test(runnerLine('hour').textContent), 'and the hour\'s count is "as of" the last good read');
    stage.setRight(withRunner(Object.assign({}, good, { ok: false, reason: 'rate-limited' })));
    assert(runnerLine('last').textContent.startsWith('Last agent push 12 minutes ago') && /^GitHub: not read \(rate-limited\); last read /.test(runnerLine('source').textContent) && runnerLine('source').className.includes('mk-shark-error'), 'a failed read keeps the last numbers and names the failure');
    // app.js's refusal when the read itself fails (its exact shape): the Runner line names it in
    // the error colour and keeps the last good numbers.
    stage.setRight(withRunner(good));
    const appSrc = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
    assert(/runner: \{ ok: false, at: null, reason \},\s*ready: \{ ok: false, at: null, total: 0, items: \[\], reason \} \}\);/.test(appSrc), 'app.js\'s refusal carries the Runner line\'s failure');
    const refusedShape = (reason) => ({ ok: true, brief: { state: 'error', reason, detail: '' }, merges: { ok: false, reason, total: 0, items: [], sources: {} }, runner: { ok: false, at: null, reason } });
    eq(stage.setRight(refusedShape('read-failed: TypeError')), true, 'app.js\'s refusal is a valid answer');
    assert(/^GitHub: not read \(read-failed: TypeError\); last read /.test(runnerLine('source').textContent) && runnerLine('source').className.includes('mk-shark-error'), 'and the Runner line shows the failure in red');
    assert(runnerLine('last').textContent.startsWith('Last agent push 12 minutes ago') && /as of the last read/.test(runnerLine('hour').textContent), 'with the last good numbers, as of their read');
    stage.setRight(empty({})); // no Runner line yet, as after a start
    stage.setRight(withRunner({ ok: false, at: null, reason: 'network-error' }));
    eq(runnerText(), 'GitHub: not read (network-error)', 'a first read that failed says only that');
    for (const [bad, label] of [
      [Object.assign({}, good, { pushesLastHour: -1 }), 'a negative count'],
      [Object.assign({}, good, { pushesLastHour: 2.5 }), 'a fractional count'],
      [Object.assign({}, good, { lastPushAt: 'soon' }), 'a time that is not a time'],
      [Object.assign({}, good, { hourCounted: 'yes' }), 'a non-boolean hourCounted'],
      [Object.assign({}, good, { lastPushBranch: 'x'.repeat(201) }), 'an overlong branch'],
      [{ ok: true, at: iso(NOW), reason: null }, 'a good read with no numbers'],
      ['nope', 'a non-object'],
      [Object.assign({}, good, { ok: 'yes' }), 'a non-boolean ok'],
      [Object.assign({}, good, { at: 'later' }), 'a read time that is not a time'],
      [Object.assign({}, good, { ok: false, reason: 7 }), 'a reason that is not text'],
      [Object.assign({}, good, { lookedBackTo: 'then' }), 'a reach that is not a time'],
      [Object.assign({}, good, { pushesLastHour: 101 }), 'a count past one page'],
      [Object.assign({}, good, { wholePage: 'yes' }), 'a non-boolean wholePage'],
    ]) eq(stage.setRight(withRunner(bad)), false, `a Runner line with ${label} is refused`);
    assert(runnerText().includes('right-malformed'), 'and shown as an error, never dropped');
    const { runnerWords, RUNNER_QUIET_MS } = require('./brain-stage.js');
    eq(RUNNER_QUIET_MS, 2 * 3600000, 'the quiet warning starts at 2 hours');
    eq(runnerWords(Object.assign({}, good, { lastPushAt: iso(NOW - 30000) }), NOW)[0].text, 'Last agent push just now (claude/s18-runner-line)', 'under a minute is "just now"');
    eq(runnerWords(Object.assign({}, good, { lastPushAt: iso(NOW - 60000), pushesLastHour: 1 }), NOW).map((l) => l.text).slice(0, 2), ['Last agent push 1 minute ago (claude/s18-runner-line)', '1 agent push in the last hour'], 'one is singular');
    eq(runnerWords(Object.assign({}, good, { lastPushAt: iso(NOW - 3 * 86400000) }), NOW)[0].text.slice(0, 26), 'Last agent push 3 days ago', 'days past 48 hours');

    const lateRead = Object.assign({}, good, { at: iso(NOW), lastPushAt: iso(NOW - 110 * 60000) });
    eq(runnerWords(lateRead, NOW + 14 * 60000)[0].error, false, 'a push under 2 hours old when read never turns red by waiting for the next read');
    eq(runnerWords(Object.assign({}, lateRead, { lastPushAt: iso(NOW - 121 * 60000) }), NOW)[0].error, true, 'one over 2 hours old when read does');
    const usageView = require('./usage-view.js');
    eq([B.USAGE_WARN_PERCENT, B.USAGE_STALE_MS], [usageView.WARN_PERCENT, usageView.STALE_MS], 'the usage bars and the top bar\'s chip share their limits');

    // Ctrl+F finds a node and focuses it.
    eq(stage.find('store'), ['pty2'], 'Ctrl+F finds a node by title');
    eq(stage.state().focusId, 'pty2', 'and puts it in focus');
    eq(stage.find('proceed'), ['pty1'], 'and by content (the question on screen)');
    assert(/^No task matches/.test((stage.find('zzz'), status())), 'no match says so');
    // Typing searches as you go and leaves keyboard focus in the box; Enter moves it to the match.
    const findBox = byId(host, 'makoStageFind');
    const nodeOf = (id) => host.all((n) => n.className.includes('mk-node') && n.attrs['data-task'] === id)[0];
    findBox.value = 's'; findBox.fire('input');
    findBox.value = 'store'; findBox.fire('input');
    eq([stage.state().focusId, !!nodeOf('pty2').focused], ['pty2', false], 'typing finds the node but leaves keyboard focus in the find box');
    findBox.fire('keydown', { key: 'Enter', preventDefault() {} });
    eq(!!nodeOf('pty2').focused, true, 'Enter moves keyboard focus to the match');
    findBox.fire('keydown', { key: 'Escape', preventDefault() {} });
    eq([findBox.value, status()], ['', ''], 'Escape in the box clears the search');
    // #876: a word typed before the pane that prints it is read: the next read updates the find line.
    eq(stage.find('harbour'), [], 'a word no pane shows yet finds nothing');
    assert(/^No task matches/.test(status()), 'and the find line says so');
    stage.update([live.pty1, Object.assign({}, live.pty2, { lines: ['Shopping at the harbour store'] }), live.pty3]);
    eq(stage.state().findHits, ['pty2'], 'the next read marks the pane that now prints the word');
    eq([status(), stage.state().focusId], ['1 found; showing Pick a store', 'pty2'], 'and the find line names it, with the node in focus');
    stage.update([live.pty1, Object.assign({}, live.pty2, { lines: ['Shopping at the harbour store'] }), live.pty3]);
    eq(status(), '1 found; showing Pick a store', 'a read with the same matches leaves the line as it is');
    stage.update([live.pty1, live.pty2, live.pty3]);
    assert(/^No task matches/.test(status()) && stage.state().findHits.length === 0, 'when the word goes away, the line says no match again');
    // #887 review run 1: the focus moves to a new match from another node, stays on a live match,
    // a matching pane that closes changes the line, and a notice survives a read with the same matches.
    const harbour = (p, text) => Object.assign({}, p, { lines: [text] });
    stage.focusTask('pty3');
    eq(stage.find('harbour'), [], 'with the focus on another node, the word finds nothing yet');
    stage.update([live.pty1, harbour(live.pty2, 'Shopping at the harbour store'), live.pty3]);
    eq([stage.state().findHits, stage.state().focusId], [['pty2'], 'pty3'], 'a read marks the new match but leaves the focus on the node Blue clicked');
    eq(status(), '1 found: Pick a store; press Enter in the box to show it', 'and the find line names the match without saying it is shown');
    findBox.value = 'harbour';
    findBox.fire('keydown', { key: 'Enter', preventDefault() {} });
    eq(stage.state().focusId, 'pty2', 'Enter in the box still moves the focus to the match');
    stage.focusTask('pty1');
    findBox.fire('input');
    eq(stage.state().focusId, 'pty2', 'typing in the box still moves the focus to the match');
    findBox.value = '';
    // With nothing in focus, a read may put the first live match in focus.
    stage.find('');
    stage.update([live.pty1, live.pty2, live.pty3]);
    stage.focusTask(null);
    eq(stage.find('harbour'), [], 'with nothing in focus, the word finds nothing yet');
    stage.update([live.pty1, harbour(live.pty2, 'Shopping at the harbour store'), live.pty3]);
    eq([stage.state().focusId, status()], ['pty2', '1 found; showing Pick a store'], 'with nothing in focus, the read puts the new match in focus');
    stage.update([live.pty1, harbour(live.pty2, 'Shopping at the harbour store'), harbour(live.pty3, 'Building the harbour page')]);
    eq(stage.state().findHits.slice().sort(), ['pty2', 'pty3'], 'a second pane that prints the word joins the matches');
    eq([stage.state().focusId, status()], ['pty2', '2 found; showing Pick a store'], 'and the focus stays on the live match it was on');
    const permNow = cardOf('permission');
    assert(permNow, 'a permission card is still on the stage for the notice check');
    permNow.all((n) => n.attrs['data-action'] === 'deny')[0].click();
    assert(/^Not sent: not-blue/.test(status()), 'a refused click puts its notice on the find line');
    stage.update([live.pty1, harbour(live.pty2, 'Shopping at the harbour store'), harbour(live.pty3, 'Building the harbour page')]);
    assert(/^Not sent: not-blue/.test(status()), 'a read with the same matches leaves the notice in place');
    stage.update([live.pty1, harbour(live.pty3, 'Building the harbour page')]);
    eq([stage.state().focusId, status()], ['pty3', '2 found; showing Build the stage'], 'when the shown match closes, the line and the focus move to the live one');
    stage.update([live.pty1]);
    eq(stage.state().findHits.slice().sort(), ['pty2', 'pty3'], 'closed panes stay found');
    assert(/^2 found, all finished: /.test(status()), 'and with every match closed, the line says "all finished", not "showing"');
    stage.update([live.pty1, live.pty2, live.pty3]);
    stage.find('');

    // Pause freezes the view, not the agents, and its cards send nothing.
    byId(host, 'makoStagePause').click();
    live.pty2 = pane('pty2', 'attention', { title: 'Pick a store', lines: QUESTION_LINES, statusSince: NOW - MIN });
    cardOf('question').all((n) => n.attrs['data-answer'] === 'opt-1')[0].userClick();
  }, () => {
    eq(sent.length, 3, 'paused: a card click sends nothing');
    assert(/^Not sent: view-paused/.test(status()), 'and says the view is paused');
    clock = NOW + 5 * 60000;
    const applied = stage.update([live.pty3]);
    eq(applied, false, 'paused: the view does not take updates');
    assert(/^Paused · last updated /.test(byId(host, 'makoStageLive').textContent), 'the live line says Paused with the last update time');
    eq(stage.state().tasks.length, 3, 'the frozen view keeps its nodes');
    byId(host, 'makoStagePause').click();
    stage.update([live.pty3]);
    eq(stage.state().tasks.length, 1, 'resumed: the closed panes leave the stage');
    eq(stage.find('store'), ['pty2'], 'a closed pane is still found by Ctrl+F (nothing disappears)');
    assert(/finished: /.test(byId(host, 'makoConvoCards').textContent), 'finished work is batched into one line');

    // Waiting on Blue with no menu Mako can read: a card that says so, with only Open pane.
    stage.update([pane('u1', 'attention', { title: 'Odd menu', lines: ['Pick one', '❯ 2. B', '  3. C'] })]);
    const odd = cardOf('unreadable');
    assert(odd && /prompt-unreadable/.test(odd.textContent), 'an unreadable menu gets a card that says so');
    eq(odd && odd.all((n) => n.tagName === 'BUTTON').map((b) => b.attrs['data-action']), ['openPane'], 'with Open pane only');
    // Pane status not reporting: the stage says why nobody shows as waiting.
    stage.update([pane('k1', 'unknown'), pane('k2', 'unknown')]);
    assert(byId(host, 'makoStatusNote') !== null, 'every pane unknown: a note says pane status isn\'t reporting');
    // Panes on long commands whose status only aged out of working: they show Working, and the
    // stage doesn't claim pane status isn't reporting.
    stage.update([pane('k3', 'unknown', { staleFrom: 'working', lastOutputAt: Date.now() }), pane('k4', 'unknown', { staleFrom: 'working', lastOutputAt: Date.now() })]);
    eq(byId(host, 'makoStatusNote'), null, 'every pane aged out of working: no "isn\'t reporting" note');
    eq(stage.state().tasks.map((x) => x.word), ['Working', 'Working'], 'and both nodes say Working');
    // A menu with a widening choice: shown as text, never a button.
    stage.update([pane('w1', 'attention', { title: 'Mode', lines: ['Pick a mode', '❯ 1. Plan', '  2. Always use plan mode', '  3. Build'] })]);
    const wq = cardOf('question');
    eq(wq.all((n) => n.attrs['data-answer']).map((b) => b.attrs['data-answer']), ['opt-1', 'opt-3'], 'the widening choice has no button');
    assert(wq.all((n) => n.attrs['data-widening'] === 'opt-2').length === 1, 'it is shown as text, to pick in the pane');
    // A menu that opens with "Yes" (here the plan-mode exit) is a permission card: no Yes button.
    stage.update([pane('w2', 'attention', { title: 'Plan', lines: ['Would you like to proceed?', '❯ 1. Yes, and auto-accept edits', '  2. Yes, and manually approve edits', '  3. No, keep planning'] })]);
    const pc = cardOf('permission');
    eq(pc && pc.all((n) => n.attrs['data-answer']).length, 0, 'a "Yes" menu gets no answer buttons, only Deny and Open pane');

    // A request too long to show whole: the card says so and has no Allow once.
    stage.update([pane('l1', 'attention', { title: 'Long', linesTruncated: true, lines: ['  step 9', '  step 10', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'] })]);
    const lc = cardOf('permission');
    assert(lc && lc.all((n) => n.attrs['data-incomplete'] === 'true').length === 1, 'a cut-off request: the card says it can\'t show the whole request');
    assert(lc && lc.all((n) => n.attrs['data-action'] === 'allowOnce').length === 0, 'and has no Allow once');

    // A failed write is visible.
    host2 = new Node('div');
    const s2 = B.createBrainStage({ doc, host: host2, now: () => NOW, inFocus: F, onKeys: () => Promise.resolve({ ok: false, reason: 'pty-gone' }), onOpenPane: () => {} });
    s2.update([pane('z', 'attention', { lines: PERMISSION_LINES })]);
    host2.all((n) => n.attrs['data-action'] === 'deny')[0].userClick();
  }, () => {
    assert(/^Not sent: pty-gone/.test(byId(host2, 'makoStageFindStatus').textContent), 'a write the pane refused is shown, never silent');
  });

  let threw = '';
  try { B.createBrainStage({ doc, host, inFocus: F }); } catch (e) { threw = e.message; }
  eq(threw, 'brain-stage: pane-bridge-missing', 'no pane bridge: refuses to mount');
  threw = '';
  try { B.createBrainStage({ doc, host, onKeys: () => {}, onOpenPane: () => {} }); } catch (e) { threw = e.message; }
  eq(threw, 'brain-stage: in-focus-card-missing', 'no In-focus card module: refuses to mount');
}

process.stdout.write('\nThe stage view: hide the shark, keep its stars and glow, or only its stars (Blue, 2026-12-19 and 2026-12-23)\n');
{
  eq(B.SHARK_VIEWS.map((v) => [v.value, v.label]), [['shark', 'Shark, stars and glow'], ['glow', 'Stars and glow'], ['stars', 'Stars only']], 'three choices, in plain words');
  eq(B.sharkViewShow('shark'), { shark: true, glow: true, stars: true }, 'the shark: every layer');
  eq(B.sharkViewShow('glow'), { shark: false, glow: true, stars: true }, 'stars and glow: the shark hidden');
  eq(B.sharkViewShow('stars'), { shark: false, glow: false, stars: true }, 'stars only: the shark and the glow hidden');
  eq(B.sharkViewShow('none'), null, 'anything else has no switches');
  eq(B.normalizeSharkView(undefined), { view: 'shark', fellBack: false }, 'nothing saved: the shark, with no complaint');
  eq(B.normalizeSharkView('stars'), { view: 'stars', fellBack: false }, 'a saved choice is kept');
  eq(B.normalizeSharkView('hidden'), { view: 'shark', fellBack: true }, 'an unknown saved value falls back to the shark, and says so');
  const host = new Node('div');
  const logs = [];
  const picked = [];
  let shark = 0;
  const stage = B.createBrainStage({
    doc, host, log: (l) => logs.push(l), now: () => NOW, inFocus: F,
    readPane: () => null, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {},
    onShark: () => { shark += 1; },
    sharkView: 'stars', onSharkView: (v) => picked.push(v),
  });
  const sel = byId(host, 'makoStageLook');
  assert(sel && sel.tagName === 'SELECT' && sel.getAttribute('aria-label') === 'What the stage shows', 'the brain tab\'s top bar has the picker, with a name');
  eq(sel.value, 'stars', 'it opens on the saved choice');
  eq(byId(host, 'makoBrain').getAttribute('data-shark-view'), 'stars', 'and the stage is marked with it');
  sel.value = 'glow'; sel.fire('change');
  eq(picked, ['glow'], 'a pick goes to app.js (which redraws the shark and saves it)');
  eq([stage.sharkView(), byId(host, 'makoBrain').getAttribute('data-shark-view')], ['glow', 'glow'], 'and the stage takes it');
  eq(stage.setSharkView('none'), false, 'a value not on the list is refused');
  eq([sel.value, stage.sharkView(), picked.length], ['glow', 'glow', 1], 'the picker goes back and nothing is sent');
  assert(logs.some((l) => /REFUSED: that is not one of the stage views \(bad-shark-view\)/.test(l)), 'the refusal is logged');
  // With the shark hidden, "What Mako knows" still opens with one visible click: the Mako button.
  const mako = byId(host, 'makoShark');
  assert(mako && mako.disabled === false, 'the Mako button stays on with the shark hidden');
  mako.userClick();
  eq(shark, 1, 'one click on it opens "What Mako knows"');
  // A pick app.js could not take is shown, never silent.
  const host3 = new Node('div');
  const logs3 = [];
  const s3 = B.createBrainStage({
    doc, host: host3, log: (l) => logs3.push(l), now: () => NOW, inFocus: F,
    readPane: () => null, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {},
    sharkView: 'hidden', onSharkView: () => { throw new Error('boom'); },
  });
  eq(byId(host3, 'makoStageLook').value, 'shark', 'an unknown saved value opens on the shark');
  eq(s3.setSharkView('stars'), false, 'a pick app.js throws on reports false');
  assert(/shark-view-failed/.test(byId(host3, 'makoStageFindStatus').textContent), 'and says so on the stage');
  assert(logs3.some((l) => /REFUSED: the stage view did not change \(shark-view-failed\): boom/.test(l)), 'and Logs get the reason');
  eq([byId(host3, 'makoStageLook').value, s3.sharkView(), byId(host3, 'makoBrain').getAttribute('data-shark-view')], ['shark', 'shark', 'shark'], 'the picker, the stage and its mark stay on the view in force');
  const logs4 = [];
  B.createBrainStage({ doc, host: new Node('div'), log: (l) => logs4.push(l), now: () => NOW, inFocus: F, readPane: () => null, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {}, sharkView: 42 });
  assert(logs4.some((l) => /stored shark view not recognised; showing the shark/.test(l)), 'a bad saved value is logged');
}

process.stdout.write('\nS81 node marks: setMarks shows the Composer log\'s words on nodes (V4a, V4d)\n');
{
  const host = new Node('div');
  const stage = B.createBrainStage({
    doc, host, log: () => {}, now: () => NOW, inFocus: F,
    readPane: () => null, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {},
  });
  const isMark = (n) => n.className.split(' ').includes('mk-node-mark');
  const nodeOf = (id) => host.all((n) => n.attrs['data-task'] === id && n.className.split(' ').includes('mk-node'))[0];
  const marksOn = (id) => (nodeOf(id) ? nodeOf(id).all(isMark) : []);
  const allMarks = () => host.all(isMark);
  stage.update([pane('a1', 'working', { title: 'Alpha' }), pane('a2', 'idle', { title: 'Beta' })]);
  assert(nodeOf('a1') && nodeOf('a2'), 'both panes have nodes');
  eq(allMarks().length, 0, 'no marks: no mark spans');
  eq(stage.setMarks(new Map([['a1', ['No receipt', 'Long run']]])), true, 'a valid Map is taken');
  const m1 = marksOn('a1');
  eq(m1.map((n) => n.textContent), ['No receipt · Long run'], 'the marked node shows its words, joined');
  eq(m1[0] && m1[0].attrs['data-marks'], '2', 'and how many marks it has');
  eq(marksOn('a2').length, 0, 'an unmarked node shows none');
  eq(stage.state().marks.get('a1'), ['No receipt', 'Long run'], 'state() reports the marks');

  // No re-render when nothing changed: a redraw would move keyboard focus.
  const before = nodeOf('a1');
  stage.setMarks(new Map([['a1', ['No receipt', 'Long run']]]));
  eq(nodeOf('a1') === before, true, 'the same marks again: the nodes are not redrawn');

  for (const [bad, what] of [
    [{ a1: ['x'] }, 'a plain object'],
    [new Map([['a1', 'x']]), 'words that are not a list'],
    [new Map([['a1', ['']]]), 'an empty word'],
    [new Map([['a1', ['x'.repeat(41)]]]), 'a word over 40 characters'],
    [new Map([['a1', ['a', 'b', 'c', 'd', 'e']]]), 'more than 4 words'],
    [new Map([[7, ['x']]]), 'an id that is not a string'],
  ]) {
    stage.setMarks(new Map([['a1', ['No receipt']]]));
    eq(stage.setMarks(bad), false, `${what}: refused`);
    eq([allMarks().length, stage.state().marks.size], [0, 0], `${what}: the marks are cleared, never left stale`);
  }

  // A paused view keeps the marks for its next redraw.
  byId(host, 'makoStagePause').click();
  stage.setMarks(new Map([['a2', ['done']]]));
  eq(allMarks().length, 0, 'paused: the frozen view is not redrawn');
  eq(stage.state().marks.get('a2'), ['done'], 'but the marks are kept');
  byId(host, 'makoStagePause').click();
  eq(marksOn('a2').map((n) => n.textContent), ['done'], 'resumed: the node shows them');

  // More than 8 tasks fold into a repo node, which counts its marked tasks.
  const many = [];
  for (let i = 0; i < 9; i++) many.push(pane(`g${i}`, 'working', { repo: 'RepoA' }));
  stage.update(many);
  stage.setMarks(new Map([['g1', ['Long run']], ['g4', ['No receipt']], ['g7', []]]));
  eq(allMarks().map((n) => n.textContent), ['2 marked'], 'a group node says how many of its tasks are marked (an empty list is no mark)');

  // S81 (V8, zoom web): a folded group keeps a short preview of its most urgent task.
  const previews = () => host.all((n) => n.className === 'mk-node-preview');
  many[5] = pane('g5', 'working', { repo: 'RepoA', title: 'Oldest working task', statusSince: NOW - 50 * MIN });
  stage.update(many);
  eq(previews().map((n) => [n.textContent, n.attrs['data-preview']]), [['Top: Oldest working task', 'g5']], 'the folded group previews its most urgent (oldest working) task');
  many[5] = pane('g5', 'working', { repo: 'RepoA', title: 'T'.repeat(80), statusSince: NOW - 50 * MIN });
  stage.update(many);
  eq(previews()[0].textContent.length <= 'Top: '.length + 60, true, 'a long title is cut short in the preview');
  byId(host, 'makoStageGroup').value = 'none';
  byId(host, 'makoStageGroup').fire('change');
  eq(previews().length, 0, 'no grouping: single nodes carry no preview');
}

{
  process.stdout.write('\nscreenLines: a pane\'s lines from its terminal screen (#235: no parsed copy)\n');
  const { isChrome } = require('./pty-parser');
  const row = (text, wrapped) => ({ text, wrapped: wrapped === true });
  const screen = [
    row('● Bash(npm test)'), row(''), row('╭────────╮'), row('│ Do you want to proceed? │'),
    row(' ❯ 1. Yes'), row('   2. Yes, and don\'t ask again for npm test commands in this '), row('project', true),
    row('   3. No, and tell Claude what to do differently (esc)'), row('⠹ Thinking'), row('esc to interrupt'), row(''), row(''),
  ];
  const r = B.screenLines(screen, { isChrome });
  eq(r.lines, ['● Bash(npm test)', 'Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and don\'t ask again for npm test commands in this project', '   3. No, and tell Claude what to do differently (esc)'],
    'blank rows, borders, spinners and "esc to interrupt" are dropped; a wrapped row joins its line; a │ border is stripped');
  eq(r.truncated, false, 'nothing was left out');
  const p = B.readPrompt(r.lines, { truncated: r.truncated });
  assert(p && p.kind === 'permission' && p.options.length === 3 && p.complete === true, 'the screen\'s menu reads as a whole permission prompt');
  const many = [];
  for (let i = 0; i < 60; i++) many.push(row(`line ${i}`));
  const m = B.screenLines(many, { isChrome, max: 40 });
  eq([m.lines.length, m.lines[0], m.truncated], [40, 'line 20', true], 'only the newest 40 lines are kept, marked truncated');
  eq(B.screenLines([row('a')], { isChrome, cutAbove: true }).truncated, true, 'rows the caller left out above mark the lines truncated');
  eq(B.screenLines([row('more', true), row('b')], { isChrome }).lines, ['more', 'b'], 'a wrapped first row starts its own line');
  eq(B.screenLines(null, { isChrome }), { lines: [], truncated: false }, 'no rows: no lines');
  let threw = '';
  try { B.screenLines([row('a')], {}); } catch (e) { threw = e.kind; }
  eq(threw, 'chrome-filter-missing', 'no noise filter: refuses instead of passing noise through');
}

process.stdout.write('\nS18: Open PR finds the PR on the pane\'s own branch (prLinkFor)\n');
{
  const GH = 'https://github.com/ABlueAI/AgentCommandCenter';
  const WTS = [{ path: 'C:/Users/blue/repos/acc-wt/s18-x', branch: 'claude/s18-x' }, { path: 'C:/Users/blue/repos/acc-wt/det', branch: '(detached)' }];
  const PRS = [
    { number: 900, headRefName: 'claude/s18-x', state: 'CLOSED' },
    { number: 910, headRefName: 'claude/s18-x', state: 'MERGED' },
    { number: 920, headRefName: 'claude/s18-x', state: 'OPEN', isCrossRepository: true }, // a fork's PR never counts
    { number: 930, headRefName: 'claude/other', state: 'OPEN' },
  ];
  const base = { worktree: 'c:\\Users\\Blue\\repos\\acc-wt\\s18-x\\', repo: 'C:\\Users\\blue\\repos\\acc', worktrees: WTS, prs: PRS, githubUrl: GH };
  const link = (over) => B.prLinkFor(Object.assign({}, base, over));
  eq(link({}), { ok: true, url: `${GH}/pull/910`, number: 910 }, 'a Windows path in either case and slash style finds the worktree; the merged PR beats the closed one; a fork\'s open PR is skipped');
  eq(link({ prs: PRS.concat([{ number: 940, headRefName: 'claude/s18-x', state: 'OPEN' }]) }).number, 940, 'an open PR on the branch comes first');
  eq(link({ prs: [{ number: 800, headRefName: 'claude/s18-x', state: 'CLOSED' }, { number: 850, headRefName: 'claude/s18-x', state: 'CLOSED' }] }).number, 850, 'among closed ones, the newest');
  eq(link({ prs: [{ number: 910, headRefName: 'claude/s18-x', state: 'MERGED' }, { number: 950, headRefName: 'claude/s18-x', state: 'CLOSED' }] }).number, 910, 'a merged PR beats a newer closed one');
  eq(link({ githubUrl: `${GH}/` }).url, `${GH}/pull/910`, 'a trailing slash on the link is dropped');
  eq(link({ worktree: undefined }).reason, 'no-folder', 'a pane with no folder has no PR');
  eq(link({ repo: '' }).reason, 'no-repo-selected', 'no project selected: refused');
  eq(link({ worktree: 'C:/Users/blue/repos/acc' }).reason, 'main-folder', 'a pane in the project\'s own folder (+ Shell) has no PR of its own');
  eq(link({ worktree: 'C:/Users/blue/repos/other-wt/a' }).reason, 'not-agent-folder', 'a folder not in the selected project\'s agent list is refused, never matched by name');
  eq(link({ worktrees: [] }).reason, 'not-agent-folder', 'a read but empty agent list (git listed only the project\'s own folder) matches no folder');
  eq(link({ worktreesListed: false }).reason, 'worktrees-not-listed', 'git listing nothing (it failed) is said as that, never "another project"');
  eq(link({ worktreesListed: false, prs: null }).reason, 'prs-not-read', 'before any list is read it says unread, not that git failed');
  assert(!/pick its project/.test(B.OPEN_PR_TEXT['not-agent-folder']), 'a folder outside the list never tells Blue to pick another project as if that were known');
  assert(/its own folder/.test(B.OPEN_PR_TEXT['not-agent-folder']), 'it names the pane-in-its-own-folder case');
  {
    const at = new Date(2026, 11, 27, 9, 5).getTime();
    eq(link({ readAt: at, prs: [] }), { ok: false, reason: 'no-pr', at: '09:05' }, 'no PR on the branch carries the local time the list was read');
    eq(link({ readAt: at, worktree: 'C:/x/y' }).at, '09:05', 'a folder outside the list carries it too');
    eq(link({ prs: [] }).at, '', 'an unknown read time is left out, never made up');
    eq(link({ readAt: NaN, prs: [] }).at, '', 'and a bad one too');
  }
  assert(!/No PR has been opened/.test(B.OPEN_PR_TEXT['no-pr']) && /Mako last got\{at\}, which can be up to about 20 minutes behind GitHub/.test(B.OPEN_PR_TEXT['no-pr']), 'no-pr never says none exists: only that the list Mako last got has none, and that it can lag GitHub by about 20 minutes');
  for (const [r, words] of Object.entries(B.OPEN_PR_TEXT)) {
    const line = `Not opened: ${r}. ${words.replace('{at}', ' at 00:00')}`;
    assert(line.length <= 200, `the refusal ${r} fits the find line's 200 characters whole (${line.length})`);
  }
  eq(link({ worktrees: [], prs: null }).reason, 'prs-not-read', 'while the lists are unread (no PR list yet) it says so, never "pick its project"');
  eq(link({ worktree: 'C:/Users/blue/repos/acc-wt/det' }).reason, 'no-branch', 'a detached folder matches no PR');
  eq(link({ prs: null }).reason, 'prs-not-read', 'the PR list not read yet: refused, not "no PR"');
  eq(link({ prs: [{ number: 930, headRefName: 'claude/other', state: 'OPEN' }] }).reason, 'no-pr', 'no PR from this branch: refused');
  eq(link({ prs: [], prsNote: 'Open PRs could not be read from GitHub' }).reason, 'prs-incomplete', 'an incomplete list (main\'s note) says the PR may be missing, never "none opened"');
  eq(link({ prsNote: 'Open PRs could not be read from GitHub' }).number, 910, 'and a PR it does hold still opens');
  eq(link({ prs: [{ number: -1, headRefName: 'claude/s18-x', state: 'OPEN' }, { number: '7', headRefName: 'claude/s18-x', state: 'OPEN' }] }).reason, 'no-pr', 'a malformed PR number is never used');
  for (const bad of ['', 'git@github.com:ABlueAI/AgentCommandCenter', 'http://github.com/a/b', 'https://github.com.evil.example/a/b', 'https://github.com/a/b/pull/1', 'https://github.com/a/b?x=1', 'javascript:alert(1)', null]) {
    eq(link({ githubUrl: bad }).reason, 'no-github-link', `a link that is not a plain https GitHub repository is refused (${JSON.stringify(bad)})`);
  }
  for (const r of ['agents-not-read', 'failed', 'prs-incomplete', 'no-folder', 'no-repo-selected', 'main-folder', 'not-agent-folder', 'worktrees-not-listed', 'no-branch', 'prs-not-read', 'no-pr', 'no-github-link', 'open-failed', 'not-blue', 'view-paused', 'pane-closed']) {
    assert(typeof B.OPEN_PR_TEXT[r] === 'string' && B.OPEN_PR_TEXT[r].length > 10, `the reason ${r} has its words`);
  }
}

process.stdout.write('\nDOM: the finished card\'s Open PR opens the pane\'s PR on Blue\'s own click only (S18)\n');
{
  const host = new Node('div');
  const asked = [];
  const logs = [];
  let answer = { ok: true, number: 910 };
  const live = { f1: pane('f1', 'turn ended', { title: 'Write the report' }) };
  const stage = B.createBrainStage({
    doc, host, log: (l) => logs.push(l), now: () => NOW, inFocus: F,
    readPane: (id) => live[id] || null,
    onKeys: () => Promise.resolve({ ok: true }),
    onOpenPane: () => {},
    onOpenPr: (id) => { asked.push(id); return typeof answer === 'function' ? answer() : Promise.resolve(answer); },
  });
  stage.update(Object.values(live));
  host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'] === 'f1')[0].click();
  const btn = () => byId(host, 'makoBrainRight').all((n) => n.attrs['data-action'] === 'openPr')[0];
  const status = () => byId(host, 'makoStageFindStatus').textContent;
  assert(btn() && btn().disabled !== true, 'a finished pane\'s card has Open PR, wired (no longer "Not wired yet")');
  btn().click();
  btn().fire('click', { isTrusted: false, type: 'click' });
  btn().fire('click', { isTrusted: true });
  assert(/^Not opened: not-blue/.test(status()), 'a click from code opens nothing and says why');
  await_(() => {
    eq(asked, [], 'a synthetic or untyped click never asks the app to open a link');
    btn().userClick();
  }, () => {
    eq(asked, ['f1'], 'Blue\'s own click asks for this pane\'s PR');
    eq(status(), 'Opening PR #910 for Write the report in your browser.', 'and the find line names the PR');
    assert(logs.some((l) => /Opening PR #910/.test(l)), 'and Logs has it');
    answer = { ok: false, reason: 'no-pr', at: '14:07' };
    btn().userClick();
  }, () => {
    assert(/^Not opened: no-pr\. This pane's branch has no PR in the PR list Mako last got at 14:07, which can be up to about 20 minutes behind GitHub/.test(status()), 'no PR: said as what the list read at that time shows, never that none exists');
    answer = { ok: false, reason: 'no-pr', at: '<b>' };
    btn().userClick();
  }, () => {
    assert(/^Not opened: no-pr\. This pane's branch has no PR in the PR list Mako last got, which/.test(status()) && !/<b>/.test(status()), 'a time that is not HH:MM is dropped, never echoed');
    answer = { ok: false, reason: 'worktrees-not-listed' };
    btn().userClick();
  }, () => {
    assert(/^Not opened: worktrees-not-listed\. Git could not list the selected project's folders/.test(status()), 'git failing is said as that');
    answer = { ok: false, reason: '<img src=x>' };
    btn().userClick();
  }, () => {
    assert(/^Not opened: open-failed\./.test(status()), 'an unknown reason from the app is shown as open-failed, never echoed');
    answer = () => Promise.reject(new Error('boom'));
    btn().userClick();
  }, () => {
    assert(/^Not opened: failed\. Open PR failed inside Mako/.test(status()), 'a failure inside Mako says so, not that the browser failed');
    assert(logs.some((l) => /REFUSED: Open PR failed \(boom\)/.test(l)), 'and Logs has its cause');
    answer = () => { throw new Error('sync boom'); };
    btn().userClick();
  }, () => {
    assert(logs.some((l) => /REFUSED: Open PR failed \(sync boom\)/.test(l)), 'a throw before any promise is caught and logged too');
    answer = { ok: true }; // no number: not proof that a PR opened
    btn().userClick();
  }, () => {
    assert(/^Not opened: open-failed\./.test(status()), 'an answer without a PR number is not taken as opened');
  });
  // Without the bridge it stays disabled.
  const host2b = new Node('div');
  const s2 = B.createBrainStage({ doc, host: host2b, now: () => NOW, inFocus: F, readPane: (id) => live[id] || null, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
  s2.update(Object.values(live));
  host2b.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'] === 'f1')[0].click();
  const b2 = byId(host2b, 'makoBrainRight').all((n) => n.attrs['data-action'] === 'openPr')[0];
  assert(b2 && b2.disabled === true, 'without an onOpenPr bridge Open PR stays disabled with its reason');
}

process.stdout.write('\nDOM: Open PR waits while the view is paused (S18)\n');
{
  const host = new Node('div');
  const asked = [];
  const live = { f2: pane('f2', 'turn ended', { title: 'Tidy the vault' }) };
  const stage = B.createBrainStage({
    doc, host, now: () => NOW, inFocus: F, readPane: (id) => live[id] || null,
    onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {},
    onOpenPr: (id) => { asked.push(id); return Promise.resolve({ ok: true, number: 5 }); },
  });
  stage.update(Object.values(live));
  host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'] === 'f2')[0].click();
  const pauseBtn = byId(host, 'makoStagePause');
  assert(pauseBtn, 'the stage has its pause button');
  if (pauseBtn) pauseBtn.click();
  const btn = byId(host, 'makoBrainRight').all((n) => n.attrs['data-action'] === 'openPr')[0];
  btn.userClick();
  await_(() => {
    eq(asked, [], 'a paused view opens nothing');
    assert(/^Not opened: view-paused/.test(byId(host, 'makoStageFindStatus').textContent), 'and says so');
  });
}

process.stdout.write('\nDOM: keyboard focus survives a stage refresh (Codex P2 on 06450b6)\n');
{
  // A stub that tracks the focused element as a browser does: removing it (or a parent) from the
  // page drops focus to nothing.
  const fdoc = { activeElement: null };
  class FNode extends Node {
    focus() { super.focus(); fdoc.activeElement = this; }
    removeChild(c) {
      const a = fdoc.activeElement;
      if (a && (a === c || c.all((n) => n === a).length)) fdoc.activeElement = null;
      return super.removeChild(c);
    }
  }
  fdoc.createElement = (tag) => new FNode(tag);
  fdoc.createElementNS = (_ns, tag) => new FNode(tag);
  const host = new FNode('div');
  const live = {
    pty1: pane('pty1', 'attention', { title: 'Run tests', lines: PERMISSION_LINES }),
    pty2: pane('pty2', 'attention', { title: 'Pick a store', lines: QUESTION_LINES }),
    pty3: pane('pty3', 'working', { title: 'Build the stage' }),
  };
  const logs = [];
  const stage = B.createBrainStage({
    doc: fdoc, host, log: (l) => logs.push(l), now: () => NOW, inFocus: F,
    readPane: (id) => live[id] || null,
    onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {},
  });
  const push = () => stage.update(Object.values(live));
  const nodeOf = (id) => host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'] === id)[0];
  const cardOf = (kind) => host.all((n) => n.tagName === 'ARTICLE' && n.attrs['data-kind'] === kind)[0];
  push();

  const node = nodeOf('pty3');
  node.focus();
  push();
  assert(nodeOf('pty3') !== node && fdoc.activeElement === nodeOf('pty3'), 'a focused task node: the refresh rebuilds it and focus moves to the new node');

  cardOf('question').all((n) => n.attrs['data-answer'] === 'opt-2')[0].focus();
  push();
  const a = fdoc.activeElement;
  assert(a && a.attrs['data-answer'] === 'opt-2' && a.parentNode && cardOf('question').all((n) => n === a).length === 1, 'a focused card answer: focus is on the same answer of the new card');

  const side = () => byId(host, 'makoBrainRight').all((n) => n.className === 'mk-side-item' && n.attrs['data-task'] === 'pty1')[0];
  side().focus();
  push();
  assert(fdoc.activeElement === side(), 'a focused "Waiting on you" item: focus stays on that item, not the node with the same task');

  nodeOf('pty2').click();
  const answers = () => byId(host, 'makoBrainRight').all((n) => n.attrs['data-action'] === 'answer');
  eq(answers().length, 3, 'the In-focus card for the question has its three answers');
  answers()[1].focus();
  push();
  assert(fdoc.activeElement === answers()[1], 'a focused In-focus answer: the same one of its like (the second) after the refresh');

  const findBox = byId(host, 'makoStageFind');
  findBox.focus();
  push();
  assert(fdoc.activeElement === findBox, 'focus outside the rebuilt parts (the find box) is left alone');

  nodeOf('pty3').focus();
  delete live.pty3;
  push();
  assert(fdoc.activeElement === null && !nodeOf('pty3'), 'a focused node whose task has gone: no focus is guessed');
  eq(logs.filter((l) => /REFUSED/.test(l)), [], 'and nothing is refused along the way');
}

process.stdout.write('\nDOM: the right panel\'s Category state, after a "group by kind" group is clicked (brief 4.1)\n');
{
  const host = new Node('div');
  const live = {};
  for (let i = 0; i < 9; i++) live[`b${i}`] = pane(`b${i}`, 'working', { title: `Build ${i}`, role: 'builder' });
  live.r0 = pane('r0', 'idle', { title: 'Review queued', role: 'reviewer' });
  live.r1 = pane('r1', 'attention', { title: 'Review asks', role: 'reviewer', lines: QUESTION_LINES, statusSince: NOW - 9 * MIN });
  live.r2 = pane('r2', 'working', { title: 'Review stuck', role: 'reviewer', lastOutputAt: NOW - 25 * MIN });
  const opened = [];
  const stage = B.createBrainStage({
    doc, host, log: () => {}, now: () => NOW, inFocus: F,
    readPane: (id) => live[id] || null,
    onKeys: () => Promise.resolve({ ok: true }), onOpenPane: (id) => opened.push(id),
  });
  stage.update(Object.values(live));
  const rightEl = () => byId(host, 'makoBrainRight');
  const groupOf = (key) => host.all((n) => n.attrs['data-group'] === key)[0];
  assert(byId(host, 'makoRightNow') !== null && byId(host, 'makoCategory') === null, 'grouped by repo: the panel shows Right now');
  // A fanned-out repo group is not a category: Right now stays.
  groupOf('AgentCommandCenter').click();
  assert(byId(host, 'makoCategory') === null && byId(host, 'makoRightNow') !== null, 'a fanned-out repo group leaves Right now in the panel');
  const sel = byId(host, 'makoStageGroup');
  sel.value = 'kind'; sel.fire('change');
  assert(byId(host, 'makoRightNow') !== null, 'switching to "group by kind" alone keeps Right now');
  groupOf('reviewer').click();
  assert(byId(host, 'makoCategory') !== null && byId(host, 'makoRightNow') === null, 'a clicked kind group opens the Category state');
  eq(byId(host, 'makoCategoryTitle').textContent, 'reviewer · 3 tasks', 'its title names the kind and its count');
  const rows = byId(host, 'makoCategory').children;
  eq(rows.map((r) => r.attrs['data-task']), ['r1', 'r2', 'r0'], 'its tasks in the stage\'s urgency order: needs you (oldest first, the stalled one too), then queued');
  eq(rows.map((r) => r.attrs['data-state']), ['needs', 'needs', 'idle'], 'each row carries its state');
  assert(rows.every((r) => r.children[0].className === 'mk-node-dot' && r.className.includes(`mk-node-${r.attrs['data-state']}`)), 'each row has a state dot in the node\'s colours');
  assert(rows[0].textContent.includes('Needs you') && rows[1].textContent.includes('Stalled') && rows[2].textContent.includes('Queued'), 'each row says its state in words');
  assert(rows.every((r) => !/builder|Build /.test(r.textContent)), 'only that kind\'s tasks are listed');
  // The one action: open the task's In-focus card.
  rows[0].click();
  const card = rightEl().children[0];
  eq(card && card.getAttribute('data-state'), 'question', 'a click on a row opens that task\'s In-focus card');
  card.all((n) => n.attrs['data-action'] === 'backToRightNow')[0].click();
  assert(byId(host, 'makoCategory') !== null, 'leaving In focus goes back to the Category it came from');
  // A refresh keeps the Category state while the group stays fanned out.
  stage.update(Object.values(live));
  assert(byId(host, 'makoCategory') !== null, 'a stage refresh keeps the Category state');
  // The kind's tasks end: the Category state goes away, never an empty list.
  const saved = { r0: live.r0, r1: live.r1, r2: live.r2 };
  delete live.r0; delete live.r1; delete live.r2;
  stage.update(Object.values(live));
  assert(stage.state().tasks.length > 8, 'still more than 8 tasks, so the groups stay and only the empty kind is tested');
  assert(byId(host, 'makoCategory') === null && byId(host, 'makoRightNow') !== null, 'with no task of that kind left, the panel shows Right now, not an empty Category');
  Object.assign(live, saved);
  stage.update(Object.values(live));
  assert(byId(host, 'makoCategory') !== null && groupOf('reviewer') === undefined, 'tasks of that kind back: the panel follows the stage, where the group is still fanned out');
  // Back to Right now folds the group on the stage too.
  rightEl().all((n) => n.attrs['data-action'] === 'categoryBack')[0].click();
  assert(byId(host, 'makoRightNow') !== null && byId(host, 'makoCategory') === null, 'Back to Right now shows Right now');
  assert(groupOf('reviewer') !== undefined, 'and folds the group on the stage');
  // A fanned-out kind group, clicked again on the stage, folds and the panel shows Right now.
  groupOf('reviewer').click();
  assert(byId(host, 'makoCategory') !== null && groupOf('reviewer') === undefined, 'a click fans the group out again (its tasks are nodes) and opens Category');
  host.all((n) => n.attrs['data-task'] === 'r1' && n.className.split(' ')[0] === 'mk-node')[0].click();
  eq(rightEl().children[0].getAttribute('data-state'), 'question', 'a fanned-out task node opens In focus over the Category');
  rightEl().children[0].all((n) => n.attrs['data-action'] === 'backToRightNow')[0].click();
  assert(byId(host, 'makoCategory') !== null, 'and back to the Category again');
  // Ctrl+F in "group by kind" fans the found task's kind out and opens its card; Back lands on that Category.
  rightEl().all((n) => n.attrs['data-action'] === 'categoryBack')[0].click();
  stage.find('Review asks');
  eq(rightEl().children[0].getAttribute('data-state'), 'question', 'Ctrl+F opens the found task\'s In-focus card');
  rightEl().children[0].all((n) => n.attrs['data-action'] === 'backToRightNow')[0].click();
  eq(byId(host, 'makoCategory') && byId(host, 'makoCategory').getAttribute('data-kind'), 'reviewer', 'and Back from it lands on the Category of the kind Ctrl+F fanned out');
  // An open strip box and a fanned-out kind: the latest click decides, and Back always means Right now.
  rightEl().all((n) => n.attrs['data-action'] === 'categoryBack')[0].click();
  const strip = (id) => byId(host, 'makoFlowStrip').all((n) => n.attrs['data-flow'] === id)[0];
  strip('running').click();
  assert(byId(host, 'makoFlowList') !== null, 'a strip box lists its tasks');
  groupOf('reviewer').click();
  assert(byId(host, 'makoCategory') !== null && byId(host, 'makoFlowList') === null, 'a kind group clicked while a box is open shows that kind');
  strip('running').click();
  assert(byId(host, 'makoFlowList') !== null && byId(host, 'makoCategory') === null, 'and a box clicked then shows the box');
  rightEl().all((n) => n.attrs['data-action'] === 'flowBack')[0].click();
  assert(byId(host, 'makoRightNow') !== null && byId(host, 'makoCategory') === null, 'whose Back to Right now shows Right now, not the kind');
  // Fewer than 9 tasks: no groups, so no Category state even in "by kind".
  for (let i = 0; i < 9; i++) delete live[`b${i}`];
  stage.update(Object.values(live));
  assert(byId(host, 'makoCategory') === null && byId(host, 'makoRightNow') !== null, '8 tasks or fewer: no groups, so Right now');
  eq(opened, [], 'nothing opened a pane by itself');
}

process.stdout.write('\nDOM: an In-focus answer acts only on Blue\'s own click (#716, #714)\n');
{
  const host = new Node('div');
  const sent = [];
  const logs = [];
  const live = { q1: pane('q1', 'attention', { title: 'Pick a store', lines: QUESTION_LINES }) };
  const stage = B.createBrainStage({
    doc, host, log: (l) => logs.push(l), now: () => NOW, inFocus: F,
    readPane: (id) => live[id] || null,
    onKeys: (id, keys) => { sent.push([id, keys]); return Promise.resolve({ ok: true }); },
    onOpenPane: () => {},
  });
  stage.update(Object.values(live));
  host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'] === 'q1')[0].click();
  const ans = () => byId(host, 'makoBrainRight').all((n) => n.attrs['data-action'] === 'answer');
  eq(ans().length, 3, 'the In-focus card shows the question\'s answers');
  ans()[0].click();
  ans()[0].fire('click', { isTrusted: false, type: 'click' });
  ans()[0].fire('click', { isTrusted: true });
  assert(/^Not sent: not-blue/.test(byId(host, 'makoStageFindStatus').textContent), 'and says why');
  assert(logs.some((l) => /REFUSED: a card answer .*not-blue/.test(l)), 'and logs the refusal');
  await_(() => {
    eq(sent, [], 'a synthetic or untyped In-focus answer sends nothing');
    ans()[1].userClick();
  }, () => { eq(sent, [['q1', '2']], 'Blue\'s own click on an In-focus answer reaches the pane as its digit'); });
}

process.stdout.write('\nDOM: the In-focus Interrupt sends Esc only on Blue\'s own click (#836)\n');
{
  const host = new Node('div');
  const sent = [];
  const logs = [];
  const live = { w1: pane('w1', 'working', { title: 'Build the stage' }) };
  const stage = B.createBrainStage({
    doc, host, log: (l) => logs.push(l), now: () => NOW, inFocus: F,
    readPane: (id) => live[id] || null,
    onKeys: (id, keys) => { sent.push([id, keys]); return Promise.resolve({ ok: true }); },
    onOpenPane: () => {},
  });
  stage.update(Object.values(live));
  host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'] === 'w1')[0].click();
  const intr = () => byId(host, 'makoBrainRight').all((n) => n.attrs['data-action'] === 'interrupt')[0];
  assert(intr(), 'a working pane in focus shows Interrupt');
  intr().click();
  intr().fire('click', { isTrusted: false, type: 'click' });
  intr().fire('click', { isTrusted: true });
  intr().fire('click', { isTrusted: true, type: 'keydown' });
  assert(/^Not sent: not-blue/.test(byId(host, 'makoStageFindStatus').textContent), 'a click from code says why, never silent');
  assert(/Interrupt \(Esc\)/.test(byId(host, 'makoStageFindStatus').textContent), 'and names Interrupt, not a card answer');
  eq(logs.filter((l) => /REFUSED: an Interrupt that was not Blue's own click \(not-blue\)/.test(l)).length, 4, 'and each of the four is logged as an Interrupt');
  await_(() => {
    eq(sent, [], 'a synthetic, untyped or keydown Interrupt sends no Esc');
    intr().userClick();
  }, () => { eq(sent, [['w1', '\u001b']], 'Blue\'s own click on Interrupt sends Esc to the pane'); });
}

process.stdout.write('\nPeek: a working pane\'s last lines, read only (S18, brief 4.4)\n');
{
  eq(B.peekLines(null), null, 'no pane: nothing to peek at');
  eq(B.peekLines({ lines: [] }), { lines: [], cut: false }, 'a pane with nothing on screen: no lines');
  const many = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  eq(B.peekLines({ lines: many }), { lines: many.slice(-B.PEEK_LINES), cut: true }, `the last ${B.PEEK_LINES} lines, and it says older ones were left out`);
  eq(B.peekLines({ lines: ['', 'a', '', 'b  ', ''] }), { lines: ['a', '', 'b'], cut: false }, 'blank lines at either end dropped, one inside kept, trailing spaces trimmed');
  eq(B.peekLines({ lines: ['a'], linesTruncated: true }).cut, true, 'a screen read that was already cut says so');
  eq(B.peekLines({ lines: Array.from({ length: B.PEEK_LINES }, (_, i) => `l${i}`) }).cut, false, `exactly ${B.PEEK_LINES} lines: nothing was left out`);
  eq(B.peekLines({ lines: ['x'.repeat(B.PEEK_LINE_CHARS)] }).lines[0].length, B.PEEK_LINE_CHARS, 'a line of exactly the limit stays whole');
  eq(B.peekLines({ lines: ['old', '', ...Array.from({ length: B.PEEK_LINES - 1 }, (_, i) => `n${i}`)] }), { lines: Array.from({ length: B.PEEK_LINES - 1 }, (_, i) => `n${i}`), cut: true }, 'a blank line at the top of the window is dropped, and it still says older lines were left out');
  const long = B.peekLines({ lines: ['x'.repeat(500)] }).lines[0];
  assert(long.length === B.PEEK_LINE_CHARS && long.endsWith('…'), 'a long line is cut with "…"');
  eq(B.peekLines({ lines: [42, null, 'ok'] }).lines, ['ok'], 'a line that isn\'t text is read as blank (and dropped at the top)');

  const host = new Node('div');
  const sent = [];
  const logs = [];
  const opened = [];
  let broken = false;
  const live = {
    w1: pane('w1', 'working', { title: 'Build the stage', lines: ['npm test', '<b>12 passing</b>', 'done in 3 s'] }),
    w2: pane('w2', 'working', { title: 'Other task', lines: ['other'] }),
  };
  const stage = B.createBrainStage({
    doc, host, log: (l) => logs.push(l), now: () => NOW, inFocus: F,
    readPane: (id) => { if (broken) throw new Error('boom'); return live[id] || null; },
    onKeys: (id, keys) => { sent.push([id, keys]); return Promise.resolve({ ok: true }); },
    onOpenPane: (id) => opened.push(id),
  });
  stage.update(Object.values(live));
  const nodeOf = (id) => host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'] === id)[0];
  const rightP = () => byId(host, 'makoBrainRight');
  const action = (id) => rightP().all((n) => n.attrs['data-action'] === id)[0];
  nodeOf('w1').click();
  assert(action('peek') && action('peek').disabled === false, 'a working pane in focus has Peek, wired (no longer "Not wired yet")');
  eq(byId(host, 'makoPeek'), null, 'no peek until Blue clicks it');
  action('peek').click();
  const box = () => byId(host, 'makoPeek');
  assert(box(), 'Peek opens a box under the In-focus card');
  eq(byId(host, 'makoPeekLines').children.map((c) => c.textContent), ['npm test', '<b>12 passing</b>', 'done in 3 s'], 'it shows the pane\'s last lines, each as plain text');
  assert(byId(host, 'makoPeekLines').all((c) => c.tagName === 'B').length === 0, 'markup in pane text is never drawn as markup');
  const readAt = new Date(NOW).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  assert(box().textContent.includes(`read at ${readAt}. Read only: nothing is sent to it.`), 'it says when it read the pane, to the second, and that it is read only');
  const linesBox = () => byId(host, 'makoPeekLines');
  eq(linesBox().scrollTop, linesBox().scrollHeight, 'it opens scrolled to the newest line');
  live.w1.lines = Array.from({ length: 12 }, (_, i) => `row ${i}`);
  stage.update(Object.values(live));
  eq(linesBox().scrollTop, linesBox().scrollHeight, 'a box at its end stays at the end as lines arrive');
  linesBox().scrollTop = 40; // Blue scrolls up to read an older line
  stage.update(Object.values(live));
  eq(linesBox().scrollTop, 40, 'a redraw keeps where Blue scrolled to');
  live.w1.lines = ['a new line'];
  action('peekAgain').click();
  eq(byId(host, 'makoPeekLines').children.map((c) => c.textContent), ['a new line'], 'Read again reads the pane as it is now');
  eq(linesBox().scrollTop, linesBox().scrollHeight, 'and shows its newest line');
  stage.update(Object.values(live));
  assert(box(), 'the peek stays open across the stage\'s redraw');
  action('peekHide').click();
  eq(box(), null, 'Hide peek closes it');
  action('peek').click();
  action('peek').click();
  eq(box(), null, 'a second click on Peek closes it too');
  action('peek').click();
  nodeOf('w2').click();
  eq(box(), null, 'focusing another task closes the peek');
  action('peek').click();
  action('backToRightNow').click();
  eq(box(), null, 'Back to Right now closes it');
  nodeOf('w2').click();
  eq(box(), null, 'and it doesn\'t come back on the next focus');
  action('peek').click();
  broken = true;
  action('peekAgain').click();
  action('peekAgain').click();
  assert(box() && box().all((n) => n.attrs['data-peek'] === 'failed').length === 1, 'a pane that can\'t be read says so, never an empty box');
  eq(logs.filter((l) => /REFUSED: Peek could not read pane w2 \(peek-failed: Error\)/.test(l)).length, 1, 'and is logged once, naming the pane and the error\'s kind, not on every redraw');
  assert(!logs.some((l) => /boom/.test(l)), 'never the error\'s own message');
  broken = false;
  action('peekAgain').click();
  broken = true;
  action('peekAgain').click();
  eq(logs.filter((l) => /peek-failed/.test(l)).length, 2, 'a good read ends the failure run, so a later failure is logged again');
  broken = false;
  delete live.w2;
  action('peekAgain').click();
  // The stage hasn't redrawn yet, so the task is still in focus; the pane itself is gone.
  assert(box() && box().all((n) => n.attrs['data-peek'] === 'closed').length === 1, 'a pane closed since says "That pane is closed."');
  eq(sent, [], 'Peek, Read again and Hide peek send nothing to any pane');
  eq(opened, [], 'and never open the pane (Blue\'s view stays on the brain tab)');
  // The pane closes and the stage redraws: the task and its peek leave together.
  stage.update(Object.values(live));
  eq(box(), null, 'a closed pane\'s peek is gone after the next redraw');
  // A peek on a pane that starts asking closes: Peek belongs to a working pane, like its button.
  live.w3 = pane('w3', 'working', { title: 'Third', lines: ['x'] });
  stage.update(Object.values(live));
  nodeOf('w3').click();
  action('peek').click();
  assert(box(), 'a peek on the third pane is open');
  live.w3 = pane('w3', 'attention', { title: 'Third', lines: QUESTION_LINES });
  stage.update(Object.values(live));
  eq(box(), null, 'once that pane asks a question, its peek closes');
}

// Small sequential runner for the promise-based clicks.
function await_(...fns) { steps.push(...fns); }
(async () => {
  for (const fn of steps) { await new Promise((r) => setImmediate(r)); fn(); }
  // S82: the shark opens "What Mako knows" on Blue's own click only.
  {
    const hostA = new Node('div');
    B.createBrainStage({ doc, host: hostA, now: () => NOW, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {} });
    const sharkA = byId(hostA, 'makoShark');
    assert(sharkA.disabled === true, 'without an onShark handler the shark stays disabled');
    const knowsA = byId(hostA, 'makoKnows');
    assert(knowsA && knowsA.hidden === true && knowsA.tagName === 'ASIDE', 'the "What Mako knows" host is mounted, hidden');
    const hostB = new Node('div');
    let opened = 0;
    const sB = B.createBrainStage({ doc, host: hostB, now: () => NOW, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {}, onShark: () => { opened += 1; } });
    const sharkB = byId(hostB, 'makoShark');
    assert(sharkB.disabled === false && sharkB.getAttribute('title') === 'What Mako knows', 'with onShark the shark is a live button titled "What Mako knows"');
    sharkB.click();
    assert(opened === 0, 'a click from code does not open it');
    sharkB.userClick();
    assert(opened === 1, "Blue's click opens it");
    assert(sB.knowsHost === byId(hostB, 'makoKnows'), 'the stage hands app.js the panel host');
    // A click on the shark's body (shark-renderer.js) goes through the same isBlueClick check.
    assert(typeof sB.sharkClicked === 'function', 'the stage hands app.js sharkClicked for a click on the shark\'s body');
    if (typeof sB.sharkClicked === 'function') {
      sB.sharkClicked({ isTrusted: false, type: 'click' });
      assert(opened === 1, 'a body click from code does not open it');
      sB.sharkClicked({ isTrusted: true, type: 'pointerup' });
      assert(opened === 1, 'a release that is not a click event does not open it');
      sB.sharkClicked({ isTrusted: true, type: 'click' });
      assert(opened === 2, 'Blue\'s click on the body opens it');
    }
    // #779: a refused shark click says so and is logged, like the cards' refusals.
    {
      const hostD = new Node('div');
      const loggedD = [];
      let openedD = 0;
      const sD = B.createBrainStage({ doc, host: hostD, now: () => NOW, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {}, log: (l) => loggedD.push(l), onShark: () => { openedD += 1; } });
      byId(hostD, 'makoShark').click();
      assert(openedD === 0 && loggedD.some((l) => /REFUSED: "What Mako knows" opens only on Blue's own click \(not-blue\)/.test(l)), '#779: a shark click from code is refused and logged');
      assert(/did not open \(not-blue\)/.test(byId(hostD, 'makoStageFindStatus').textContent), '#779: and the stage shows why');
      const before = loggedD.length;
      sD.sharkClicked({ isTrusted: true, type: 'pointerup' });
      assert(openedD === 0 && loggedD.length > before, '#779: a body release that is not a click is refused and logged too');
      sD.sharkClicked({ isTrusted: true, type: 'click' });
      assert(openedD === 1, '#779: Blue\'s own click still opens it');
    }
    const hostC = new Node('div');
    const logged = [];
    B.createBrainStage({ doc, host: hostC, now: () => NOW, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {}, log: (l) => logged.push(l), onShark: () => { throw new Error('x'); } });
    byId(hostC, 'makoShark').userClick();
    assert(logged.some((l) => /knows-open-failed/.test(l)), 'a handler that throws is logged, not lost');
  }
  // S18: "PRs merged, last 7 days" with a small trend line (docs/DESIGN-BRIEF-1.1.md 4.1 item 7).
  // Local clock times, so the days are the same in any time zone.
  {
    const at = new Date(2026, 11, 26, 9, 30).getTime(); // Sat 26 December
    const m = (n, d, hh) => ({ number: n, title: `PR ${n}`, mergedAt: new Date(2026, 11, d, hh, 5).toISOString() });
    const items = [m(900, 26, 1), m(899, 25, 23), m(898, 25, 0), m(897, 24, 18), m(896, 22, 12), m(895, 20, 0), m(894, 19, 23)];
    const t = B.mergeTrend(items, items.length, at);
    eq(t.days.map((x) => x.label), ['Sun 20', 'Mon 21', 'Tue 22', 'Wed 23', 'Thu 24', 'Fri 25', 'today'], 'the trend has today and the 6 days before, oldest first, named as Blue reads them');
    eq(t.days.map((x) => x.count), [1, 0, 1, 0, 1, 2, 1], 'each merge counts on its own local day, the first and last minutes of a day included');
    eq([t.max, t.partial, t.unread], [2, false, 0], 'the highest day, nothing short, every time read');
    eq(t.days.reduce((a, x) => a + x.count, 0), 6, 'a merge on the day before the 7 (Sat 19, 11 PM) is in the week but not on the line');
    const later = B.mergeTrend([m(901, 27, 8)].concat(items), items.length + 1, at);
    eq([later.days[6].count, later.outside], [1, 2], 'a merge stamped after today (a clock ahead) is put on no day, and counted apart (with the one before the 7)');
    eq(t.outside, 1, 'the merge on the day before the 7 is counted apart too');
    assert(/\(1 not on these days: before Sun 20 or after today\)$/.test(B.trendWords(t)), 'and the words say so, so the line adding up short is explained');
    const short = B.mergeTrend(items.concat([{ number: 1, title: null, mergedAt: 'not a time' }]), 250, at);
    eq([short.partial, short.unread], [true, 1], 'more counted than listed is marked partial; a time that can not be read is counted apart');
    const words = B.trendWords(short);
    assert(words.startsWith('Per day, Sun 20 to today: 1, 0, 1, 0, 1, 2, 1') && /oldest days may be short/.test(words) && /1 with a time that could not be read/.test(words), 'its words give each day and say what is short or unread');
    // Calendar days, not 24-hour steps: half an hour after midnight on the day after a clock change
    // (US, 8 March 2026), 24-hour steps would land on 2 March at 23:30 in a US zone. This check
    // bites only where the clock changes then, so it also runs in a child Node set to New York's zone.
    const marchDays = ['2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09'];
    const march = B.mergeTrend([], 0, new Date(2026, 2, 9, 0, 30).getTime());
    eq(march.days.map((x) => x.day), marchDays, 'calendar days, not 24-hour steps (this machine\'s zone)');
    const ny = require('child_process').execFileSync(process.execPath, ['-e', `
      const B = require(${JSON.stringify(require('path').join(__dirname, 'brain-stage.js'))});
      const shift = new Date(2026, 2, 1).getTimezoneOffset() - new Date(2026, 2, 15).getTimezoneOffset();
      process.stdout.write(JSON.stringify({ shift, days: B.mergeTrend([], 0, new Date(2026, 2, 9, 0, 30).getTime()).days.map((x) => x.day) }));
    `], { env: Object.assign({}, process.env, { TZ: 'America/New_York' }), encoding: 'utf8' });
    const nyOut = JSON.parse(ny);
    eq(nyOut.shift, 60, 'the child Node is in a zone whose clock moved on 8 March (else the next check proves nothing)');
    eq(nyOut.days, marchDays, 'calendar days, not 24-hour steps, across New York\'s clock change');
    eq(B.mergeTrend([], 0, new Date(2026, 2, 2, 8, 0).getTime()).days[0].day, '2026-02-24', 'across a month end');
    eq(B.mergeTrend([], 0, new Date(2027, 0, 2, 8, 0).getTime()).days[0].label, 'Sun 27', 'across a year end');
    // In the panel: the line and its words under the week's count.
    const hostT = new Node('div');
    const sT = B.createBrainStage({ doc, host: hostT, now: () => at, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {} });
    const brief = { state: 'none', days: 7 };
    eq(sT.setRight({ ok: true, brief, merges: { ok: true, total: items.length, items, sources: { git: { ok: true, at: new Date(at).toISOString(), reason: null } } } }), true, 'the week is taken');
    const svgT = byId(hostT, 'makoMergeTrend');
    assert(svgT && svgT.getAttribute('role') === 'img' && /^PRs merged\. Per day, Sun 20 to today: 1, 0, 1, 0, 1, 2, 1 \(1 not on these days/.test(svgT.getAttribute('aria-label')), 'the trend line is an image named by its numbers');
    const poly = svgT.children[0];
    const pts = poly.getAttribute('points').split(' ').map((p) => p.split(',').map(Number));
    eq(pts.length, 7, 'one point a day');
    eq([pts[0][0], pts[6][0]], [0, 100], 'from edge to edge');
    eq([pts[1][1], pts[5][1], pts[0][1]], [22, 2, 12], 'no merges sits on the floor, the busiest day at the top, the rest in proportion');
    eq(byId(hostT, 'makoMergeTrendWords').textContent, 'Per day, Sun 20 to today: 1, 0, 1, 0, 1, 2, 1 (1 not on these days: before Sun 20 or after today)', 'and its words show under it');
    const order = byId(hostT, 'makoRightMerges').children.map((n) => n.attrs.id || n.className);
    assert(order.indexOf('makoMergeTrend') === 1 && order.indexOf('makoRightMergeList') > order.indexOf('makoMergeTrendWords'), 'under the week\'s count, above the list');
    // A week whose only listed merge is before the 7 days, and more counted than listed: a flat line
    // on the floor (never NaN), with both gaps said in the panel's words.
    sT.setRight({ ok: true, brief, merges: { ok: true, total: 3, items: [m(894, 19, 23)], sources: { git: { ok: true, at: new Date(at + 1000).toISOString(), reason: null } } } });
    const flat = byId(hostT, 'makoMergeTrend').children[0];
    eq([flat.getAttribute('data-max'), flat.getAttribute('points').split(' ').map((p) => Number(p.split(',')[1]))], ['0', [22, 22, 22, 22, 22, 22, 22]], 'no merge on the 7 days draws a flat line on the floor');
    const flatWords = byId(hostT, 'makoMergeTrendWords').textContent;
    assert(flatWords.startsWith('Per day, Sun 20 to today: 0, 0, 0, 0, 0, 0, 0') && /oldest days may be short/.test(flatWords) && /1 not on these days/.test(flatWords), 'and the panel\'s words say the list is short and one merge is outside the days');
    sT.setRight({ ok: true, brief, merges: { ok: true, total: 0, items: [], sources: { git: { ok: true, at: new Date(at).toISOString(), reason: null } } } });
    eq(byId(hostT, 'makoMergeTrend'), null, 'an empty week draws no line, only "Nothing merged"');
    sT.setRight({ ok: true, brief, merges: { ok: false, reason: 'merge-history-invalid', total: 0, items: [], sources: {} } });
    eq(byId(hostT, 'makoMergeTrend'), null, 'a store that could not be read draws no line');
    const css = require('fs').readFileSync(require('path').join(__dirname, 'styles.css'), 'utf8');
    assert(/\.mk-right-trend polyline \{[^}]*fill: none;[^}]*vector-effect: non-scaling-stroke;/.test(css), 'the line is a stroke that keeps its width when the panel stretches it');
  }
  // S18, Mako main's look on aeea7b4: the brief says how old it is, marks a PR merged since, and
  // says plainly when today's is missing. Local clock times, so any time zone gives the same day.
  {
    let at = new Date(2026, 11, 23, 12, 42).getTime();
    const hostR = new Node('div');
    const sR = B.createBrainStage({ doc, host: hostR, now: () => at, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {} });
    const merged = new Date(2026, 11, 23, 11, 16).toISOString();
    const before = new Date(2026, 11, 23, 6, 0).toISOString();
    const mergesR = { ok: true, total: 2, items: [{ number: 741, title: 'S19', mergedAt: merged }, { number: 745, title: 'S81', mergedAt: before }], sources: { git: { ok: true, at: merged, reason: null } } };
    const briefR = { state: 'ok', date: '2026-12-23', ranAt: '2026-12-23 07:30', head: ['First: merge #741, it is marked ready.', 'Usage: 41%.'], rest: ['Merged overnight', '#745 "S81"', 'Waits on you', '#741 "S19": marked ready'], cut: 0 };
    eq(sR.setRight({ ok: true, brief: briefR, merges: mergesR }), true, 'a brief with its time is taken');
    eq(byId(hostR, 'makoBriefAsOf').textContent, 'Today\'s brief, as of 7:30 AM', 'today\'s brief is headed with the note\'s own time');
    let first = byId(hostR, 'makoRightBrief').all((n) => n.className === 'mk-right-line')[0];
    eq(first.textContent, 'First: merge #741, it is marked ready. (#741 merged since, 11:16 AM)', 'a PR the brief names that merged since is marked, with when');
    byId(hostR, 'makoBriefMore').click();
    const restLines = byId(hostR, 'makoBriefRest').all((n) => n.className === 'mk-right-line').map((n) => n.textContent);
    eq(restLines[1], '#745 "S81"', 'a PR merged before the brief was written is not marked');
    assert(/merged since, 11:16 AM/.test(restLines[3]), 'the rest is marked too');
    eq(byId(hostR, 'makoBriefMissing'), null, 'today\'s brief is there: nothing is missing');
    eq(sR.setRight({ ok: true, brief: Object.assign({}, briefR, { ranAt: '2026-12-22 07:30' }), merges: mergesR }), false, 'a time from another day than the note is refused');
    eq(sR.setRight({ ok: true, brief: Object.assign({}, briefR, { ranAt: '7:30' }), merges: mergesR }), false, 'a malformed time is refused');

    // Yesterday's note, after 7:30: today's is missing, said plainly, as an error.
    const old = Object.assign({}, briefR, { date: '2026-12-22', ranAt: '2026-12-22 07:31' });
    eq(sR.setRight({ ok: true, brief: old, merges: mergesR }), true, 'yesterday\'s brief is taken');
    const missing = byId(hostR, 'makoBriefMissing');
    assert(missing && missing.className.includes('mk-shark-error') && missing.textContent.startsWith('Today\'s brief is missing'), 'after 7:30 with no note for today, it says today\'s brief is missing');
    eq(byId(hostR, 'makoBriefAsOf').textContent, 'The latest brief, 2026-12-22', 'and never that today\'s is still to come');
    first = byId(hostR, 'makoRightBrief').all((n) => n.className === 'mk-right-line')[0];
    assert(/#741 merged since, 11:16 AM/.test(first.textContent), 'yesterday\'s advice is marked stale too');
    // Before 7:30 it is still coming.
    at = new Date(2026, 11, 23, 7, 29).getTime();
    sR.setRight({ ok: true, brief: Object.assign({}, old, { head: ['Old.'] }), merges: { ok: true, total: 0, items: [], sources: {} } });
    eq(byId(hostR, 'makoBriefMissing'), null, 'before 7:30 nothing is missing yet');
    eq(byId(hostR, 'makoBriefAsOf').textContent, 'The latest brief, 2026-12-22 (today\'s is written at 7:30)', 'and today\'s is still to come');
    // No brief at all, after 7:30.
    at = new Date(2026, 11, 23, 9, 0).getTime();
    sR.setRight({ ok: true, brief: { state: 'none', days: 7 }, merges: { ok: true, total: 0, items: [], sources: {} } });
    assert(byId(hostR, 'makoBriefMissing') !== null, 'no brief in the week, after 7:30: today\'s is missing');
    // A note with no time (one Blue wrote himself) says so, and compares merges with 7:30.
    sR.setRight({ ok: true, brief: { state: 'ok', date: '2026-12-23', head: ['Look at #741.'], rest: [], cut: 0 }, merges: mergesR });
    eq(byId(hostR, 'makoBriefAsOf').textContent, 'Today\'s brief, 2026-12-23 (its time is not in the note)', 'a note with no time says so');
    assert(/#741 merged since/.test(byId(hostR, 'makoRightBrief').textContent), 'and a PR merged after 7:30 is still marked');
  }
  // S18 (design brief 4.1 item 5): the evening summary's own lines, under the brief, the rest one click away.
  {
    const at = new Date(2026, 11, 23, 22, 30).getTime();
    const hostS = new Node('div');
    const sS = B.createBrainStage({ doc, host: hostS, now: () => at, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {} });
    const noMerges = { ok: true, total: 0, items: [], sources: {} };
    const brief = { state: 'none', days: 7 };
    eq(sS.setRight({ ok: true, brief, merges: noMerges }), true, 'an answer from before the summary was read is taken');
    eq(byId(hostS, 'makoRightSummary').textContent, 'Evening summary not read (summary-not-read).', 'and says the summary was not read, never nothing');
    const summary = { state: 'ok', date: '2026-12-23', ranAt: '2026-12-23 22:00', head: ['Merged today: #741.', 'Blocked: #852.'], rest: ['Waits on you', '#838'], cut: 3 };
    eq(sS.setRight({ ok: true, brief, summary, merges: noMerges }), true, 'a summary is taken');
    eq(byId(hostS, 'makoSummaryAsOf').textContent, 'Tonight\'s summary, as of 10:00 PM', 'tonight\'s summary is headed with its own time');
    eq(byId(hostS, 'makoRightSummary').all((n) => n.className === 'mk-right-line').map((n) => n.textContent), ['Merged today: #741.', 'Blocked: #852.'], 'its first lines show');
    const more = byId(hostS, 'makoSummaryMore');
    eq(more.textContent, 'Show the whole summary (5 more lines)', 'the rest, and what the note holds past it, is counted');
    eq(byId(hostS, 'makoSummaryRest'), null, 'the rest is closed at first');
    more.click();
    eq(byId(hostS, 'makoSummaryRest').all((n) => n.className === 'mk-right-line').map((n) => n.textContent), ['Waits on you', '#838'], 'a click opens the rest');
    // A redraw keeps where Blue had scrolled the open summary (as the brief's, Codex P2 on b507ce0).
    byId(hostS, 'makoSummaryRest').scrollTop = 90;
    eq(sS.setRight({ ok: true, brief, summary, merges: { ok: true, total: 0, items: [], sources: { git: { ok: true, at: new Date(at).toISOString(), reason: null } } } }), true, 'a later read redraws the panel');
    eq(byId(hostS, 'makoSummaryRest').scrollTop, 90, 'and keeps the open summary\'s scroll position');
    assert(/and 3 more lines in the note itself \(Mako\/Summaries\/2026-12-23\.md\)/.test(byId(hostS, 'makoSummaryRest').textContent), 'and names the note for what was cut');
    // The two toggles are separate, both ways: a brief with a rest of its own.
    const briefOk = { state: 'ok', date: '2026-12-23', head: ['Brief first.'], rest: ['Brief rest.'], cut: 0 };
    sS.setRight({ ok: true, brief: briefOk, summary, merges: noMerges });
    assert(byId(hostS, 'makoSummaryRest') !== null && byId(hostS, 'makoBriefRest') === null, 'the summary open leaves the brief closed');
    byId(hostS, 'makoSummaryMore').click();
    byId(hostS, 'makoBriefMore').click();
    assert(byId(hostS, 'makoBriefRest') !== null && byId(hostS, 'makoSummaryRest') === null, 'the brief open leaves the summary closed');
    byId(hostS, 'makoBriefMore').click();
    sS.setRight({ ok: true, brief, summary: Object.assign({}, summary, { date: '2026-12-22', ranAt: '2026-12-22 22:00' }), merges: noMerges });
    eq(byId(hostS, 'makoSummaryAsOf').textContent, 'Last night\'s summary, 2026-12-22, as of 10:00 PM', 'last night\'s is named as such');
    sS.setRight({ ok: true, brief, summary: { state: 'ok', date: '2026-12-19', head: ['Old.'], rest: [], cut: 0 }, merges: noMerges });
    eq(byId(hostS, 'makoSummaryAsOf').textContent, 'The latest summary, 2026-12-19', 'an older one, with no time, gives its date');
    eq(byId(hostS, 'makoSummaryMore'), null, 'a short summary has no toggle');
    sS.setRight({ ok: true, brief, summary: { state: 'none', days: 7 }, merges: noMerges });
    assert(/No evening summary in the vault's Mako\/Summaries folder in the last 7 days/.test(byId(hostS, 'makoRightSummary').textContent), 'none in the week says so');
    sS.setRight({ ok: true, brief, summary: { state: 'error', reason: 'summary-too-large', detail: '70000 bytes, over 65536', date: '2026-12-23' }, merges: noMerges });
    const err = byId(hostS, 'makoRightSummary').all((n) => (n.className || '').includes('mk-shark-error'))[0];
    eq(err && err.textContent, 'Evening summary not read (summary-too-large: 70000 bytes, over 65536), 2026-12-23.', 'a refused summary is named as an error');
    eq(sS.setRight({ ok: true, brief, summary: { state: 'ok', date: 'tonight', head: [], rest: [], cut: 0 }, merges: noMerges }), false, 'a malformed summary refuses the answer');
    assert(/right-malformed/.test(byId(hostS, 'makoRightSummary').textContent), 'and the summary section says so');
    // app.js's refused answer (a failed or missing read) names its reason in the summary section too.
    const failed = (reason) => ({ ok: true, brief: { state: 'error', reason, detail: '' }, summary: { state: 'error', reason, detail: '' }, merges: { ok: false, reason, total: 0, items: [], sources: {} } });
    eq(sS.setRight(failed('read-failed: Error')), true, 'a refused read is a valid answer');
    eq(byId(hostS, 'makoRightSummary').textContent, 'Evening summary not read (read-failed: Error).', 'and the summary names the failed read, not "not read"');
    const appSrc = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
    const refusedSrc = /const refused = \(reason\) => \(\{[\s\S]*?merges:/.exec(appSrc);
    assert(refusedSrc && /summary: \{ state: 'error', reason, detail: '' \}/.test(refusedSrc[0]), 'app.js\'s refused answer carries the summary\'s reason');
  }
  // S18: "Ready to merge" with PR links in Right now (brief 4.1 item 7), from brain-ready.js.
  {
    const hostY = new Node('div');
    const opened = [];
    let openAnswer = { ok: true };
    const sY = B.createBrainStage({ doc, host: hostY, now: () => NOW, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {}, onOpenReadyPr: (n) => { opened.push(n); return openAnswer; } });
    const base = { ok: true, brief: { state: 'none', days: 7 }, merges: { ok: true, total: 0, items: [], sources: {} } };
    eq(sY.setRight(base), true, 'an answer with no ready list (an older main) is still taken');
    assert(byId(hostY, 'makoRightReady').textContent.includes('Marked ready on GitHub: not read yet.'), 'and the list says it is not read yet, never "nothing ready"');
    const heads = (host) => host.all((n) => n.className === 'mk-overline').map((n) => n.textContent);
    assert(heads(hostY).includes('Marked ready on GitHub') && !heads(hostY).includes('Ready to merge'), 'the list is headed "Marked ready on GitHub", never "Ready to merge" (GitHub\'s ready is not READY TO MERGE)');
    const at = new Date(NOW).toISOString();
    const ready = { ok: true, at, total: 3, items: [{ number: 935, title: 'Read aloud: whole sentences' }, { number: 943, title: 'Morning brief retry' }] };
    eq(sY.setRight(Object.assign({}, base, { ready })), true, 'a ready list is taken');
    const box = byId(hostY, 'makoRightReady');
    assert(box.textContent.includes('3 marked ready on GitHub. Each PR\'s TLDR says whether it is READY TO MERGE.'), 'the count says it is GitHub\'s ready state, and that the TLDR holds the verdict');
    const rows = byId(hostY, 'makoRightReadyList').all((n) => n.tagName === 'button' || n.tagName === 'BUTTON');
    eq(rows.map((b) => b.textContent), ['#935 Read aloud: whole sentences', '#943 Morning brief retry'], 'each ready PR is a row with its number and title');
    assert(box.textContent.includes('and 1 more on GitHub'), 'PRs past the listed ones are counted, not dropped');
    assert(/GitHub: read \d\d:\d\d/.test(box.textContent), 'and when GitHub was read');
    rows[0].click();
    await new Promise((r) => setImmediate(r));
    eq(opened, [935], 'clicking a row opens that PR');
    openAnswer = { ok: false, reason: 'url-protocol-not-allowed' };
    byId(hostY, 'makoRightReadyList').all((n) => n.attrs['data-pr'] === '943')[0].click();
    await new Promise((r) => setImmediate(r));
    assert(/Could not open #943: url-protocol-not-allowed/.test(byId(hostY, 'makoStageFindStatus').textContent), 'a refused open is said, with its reason');
    // A failed read keeps the last list, with its time and the reason.
    eq(sY.setRight(Object.assign({}, base, { ready: Object.assign({}, ready, { ok: false, reason: 'rate-limited' }) })), true, 'a failed read with an older list is taken');
    const stale = byId(hostY, 'makoRightReady');
    assert(stale.textContent.includes('GitHub: not read (rate-limited); this list is from') && byId(hostY, 'makoRightReadyList') !== null, 'the old list stays, marked with its time and the reason');
    eq(sY.setRight(Object.assign({}, base, { ready: { ok: false, at: null, total: 0, items: [], reason: 'network-error' } })), true, 'a first read that failed is taken');
    const never = byId(hostY, 'makoRightReady');
    assert(never.textContent.includes('The PRs marked ready could not be read from GitHub (network-error)') && never.children[0].className.includes('mk-shark-error'), 'and shown as an error, never as nothing ready');
    eq(sY.setRight(Object.assign({}, base, { ready: { ok: true, at, total: 0, items: [] } })), true, 'an empty list is taken');
    assert(byId(hostY, 'makoRightReady').textContent.includes('No PR is marked ready on GitHub.'), 'and says no PR is marked ready');
    eq(sY.setRight(Object.assign({}, base, { ready: { ok: true, at, total: 1, items: [{ number: -1, title: 'x' }] } })), false, 'a bad PR number is refused');
    eq(sY.setRight(Object.assign({}, base, { ready: { ok: true, at, total: 0, items: [{ number: 5, title: 'x' }] } })), false, 'more rows than the count is refused');
    eq(sY.setRight(Object.assign({}, base, { ready: { ok: true, at, total: 1, items: [{ number: 5, title: '' }] } })), false, 'an empty title is refused');
    assert(byId(hostY, 'makoRightReady').textContent.includes('right-malformed'), 'and a refused answer shows as an error in the list too');
    const bad = (r) => sY.setRight(Object.assign({}, base, { ready: r }));
    eq(bad({ ok: 'yes', at, total: 0, items: [] }), false, 'an ok that is not true or false is refused');
    eq(bad({ ok: true, at: null, total: 0, items: [] }), false, 'a good read with no time is refused');
    eq(bad({ ok: false, at: 5, total: 0, items: [] }), false, 'a time that is not text is refused');
    eq(bad({ ok: true, at, total: 1.5, items: [] }), false, 'a count that is not a whole number is refused');
    eq(bad({ ok: true, at, total: -1, items: [] }), false, 'a negative count is refused');
    eq(bad({ ok: true, at, total: 101, items: Array.from({ length: 101 }, (_, i) => ({ number: i + 1, title: 't' })) }), false, 'more than 100 rows are refused');
    eq(bad({ ok: true, at, total: 1, items: [{ number: 5, title: 'x'.repeat(401) }] }), false, 'a title over 400 characters is refused');
    eq(bad({ ok: false, at: null, total: 0, items: [], reason: '' }), true, 'a failed read with no reason is taken');
    assert(byId(hostY, 'makoRightReady').textContent.includes('(ready-not-read)'), 'and named ready-not-read');
    // A brain-right-read that failed outright (app.js refused()) marks the list as failed, and drops an older list.
    sY.setRight(Object.assign({}, base, { ready }));
    eq(sY.setRight({ ok: true, brief: { state: 'error', reason: 'read-failed: Error', detail: '' }, merges: { ok: false, reason: 'read-failed: Error', total: 0, items: [], sources: {} }, ready: { ok: false, at: null, total: 0, items: [], reason: 'read-failed: Error' } }), true, 'app.js\'s refused answer is taken');
    assert(byId(hostY, 'makoRightReady').textContent.includes('could not be read from GitHub (read-failed: Error)'), 'and the list shows the failure, not "not read yet"');
    // Five rows, then "Show all", as the merges list does, so the brief and the merges stay in view.
    const many = { ok: true, at, total: 60, items: Array.from({ length: 50 }, (_, i) => ({ number: 1000 + i, title: `PR ${i}` })) };
    eq(sY.setRight(Object.assign({}, base, { ready: many })), true, 'a long list is taken');
    const rowsOf = () => byId(hostY, 'makoRightReadyList').all((n) => /^button$/i.test(n.tagName));
    eq(rowsOf().length, B.READY_SHOWN, 'a long list shows five rows at first');
    eq(B.READY_SHOWN, B.MERGES_SHOWN, 'as many as the merges list shows');
    eq(byId(hostY, 'makoReadyMore').textContent, 'Show all 60', 'and a "Show all" button with the full count');
    assert(!byId(hostY, 'makoRightReady').textContent.includes('more on GitHub'), 'the count of unlisted PRs waits for "Show all"');
    const order = hostY.all((n) => n.className === 'mk-overline').map((n) => n.textContent);
    assert(order.indexOf('Marked ready on GitHub') < order.indexOf('Brief and summary') && order.indexOf('Brief and summary') < order.indexOf('Merged this week'), 'the brief and the merges still follow it');
    byId(hostY, 'makoReadyMore').click();
    eq(rowsOf().length, 50, '"Show all" shows every listed row');
    assert(byId(hostY, 'makoRightReady').textContent.includes('and 10 more on GitHub'), 'and counts the ones past the listed fifty');
    eq([byId(hostY, 'makoReadyMore').textContent, byId(hostY, 'makoReadyMore').attrs['aria-expanded']], ['Show fewer', 'true'], 'then offers "Show fewer"');
    sY.setRight(Object.assign({}, base, { ready: Object.assign({}, many, { at: new Date(NOW + 60000).toISOString() }) }));
    eq(rowsOf().length, 50, 'the choice survives a refresh');
    byId(hostY, 'makoReadyMore').click();
    eq(rowsOf().length, 5, '"Show fewer" goes back to five');
    // With no open handler, rows are plain text, not buttons that do nothing.
    const hostZ = new Node('div');
    const sZ = B.createBrainStage({ doc, host: hostZ, now: () => NOW, inFocus: F, onKeys: () => ({ ok: true }), onOpenPane: () => {} });
    sZ.setRight(Object.assign({}, base, { ready }));
    const zl = byId(hostZ, 'makoRightReadyList');
    eq(zl.all((n) => /^button$/i.test(n.tagName)).length, 0, 'with no open handler, rows are not buttons');
    assert(zl.textContent.includes('#935 Read aloud'), 'but still list the PRs');
  }
  // The state lines are sentences in a plain list, not the two-column name/value grid that cut them off.
  {
    const css = require('fs').readFileSync(require('path').join(__dirname, 'styles.css'), 'utf8');
    assert(/#makoRightNowDaily\s*\{\s*display:\s*block;\s*list-style:\s*none;\s*padding:\s*0;\s*\}/.test(css), 'the brief and summary list is one line per row (display: block), not the .mk-props grid');
  }
  // S18 (brief 4.1, item 7): the right panel's Activity list, with times.
  process.stdout.write('\nActivity list\n');
  {
    const prev = new Map([['a', B.buildTask(pane('a', 'working'), NOW)], ['b', B.buildTask(pane('b', 'working'), NOW)], ['c', B.buildTask(pane('c', 'working'), NOW)]]);
    const next = [B.buildTask(pane('a', 'working'), NOW + MIN), B.buildTask(pane('b', 'attention', { lines: QUESTION_LINES }), NOW + MIN), B.buildTask(pane('d', 'working'), NOW + MIN)];
    eq(B.activityChanges(prev, next, NOW + MIN).map((x) => [x.id, x.word, x.at]), [['b', 'Needs you', NOW + MIN], ['d', 'New, Working', NOW + MIN], ['c', 'Closed', NOW + MIN]], 'a changed state, a new pane and a closed one are changes; an unchanged pane is not');
    const closed = new Map([['c', Object.assign({}, prev.get('c'), { state: 'exited', word: 'Closed' })]]);
    eq(B.activityChanges(closed, [], NOW), [], 'a pane already closed is not closed again');
    eq(B.activityChanges(new Map([['s', B.buildTask(pane('s', 'working'), NOW)]]), [B.buildTask(pane('s', 'working', { lastOutputAt: NOW - 25 * MIN }), NOW)], NOW).map((x) => [x.word, x.at]), [['Stalled', NOW - 25 * MIN + B.STALL_SILENCE_MS]], 'a pane that stalls is a change, timed when its silence passed the limit, not when the stage read it');
    eq(B.activityChanges(null, null, NOW), [], 'nothing read: no changes, no throw');
    eq(B.activityChanges(new Map(), [B.buildTask(pane('x', 'exited'), NOW)], NOW).map((x) => x.word), ['Exited'], 'a pane first read as exited is "Exited", not "New, Exited"');
    const wasWorking = new Map([['e', B.buildTask(pane('e', 'working'), NOW)]]);
    const exited = B.buildTask(pane('e', 'exited'), NOW);
    eq(B.activityChanges(wasWorking, [exited], NOW).map((x) => x.word), ['Exited'], 'a working pane that exits gives one "Exited" line');
    eq(B.activityChanges(new Map([['e', exited]]), [], NOW), [], 'and no "Closed" line when it then disappears');
    eq(B.activityChanges(new Map([['e', exited]]), [B.buildTask(pane('e', 'working'), NOW)], NOW).map((x) => x.word), ['New, Working'], 'a pane that comes back after it closed is new again');
    const quiet = B.buildTask(pane('q', 'unknown', { staleFrom: 'working', lastOutputAt: NOW }), NOW);
    eq(B.activityChanges(wasWorking.set('q', B.buildTask(pane('q', 'working'), NOW)), [B.buildTask(pane('e', 'working'), NOW), quiet], NOW), [], 'a quiet working pane aging into a stale "Status unknown" is not a change');
    eq(B.activityChanges(new Map([['q', quiet]]), [B.buildTask(pane('q', 'working'), NOW)], NOW), [], 'nor is its return to Working');
    eq(B.activityChanges(new Map([['q', B.buildTask(pane('q', 'working'), NOW)]]), [B.buildTask(pane('q', 'unknown'), NOW)], NOW).map((x) => x.word), ['Status unknown'], 'a status unknown for another reason is still listed');

    let at = new Date(2026, 11, 25, 15, 4).getTime();
    const pa = (id, status, extra) => pane(id, status, Object.assign({ statusSince: at - MIN, lastOutputAt: at }, extra));
    const hostA = new Node('div');
    const sA = B.createBrainStage({ doc, host: hostA, now: () => at, inFocus: F, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
    const activity = () => byId(hostA, 'makoActivity');
    assert(/^No changes since Mako opened/.test(activity().textContent), 'before any change, the list says so plainly');
    sA.update([pa('p1', 'working', { title: 'Build S18' }), pa('p2', 'working', { title: 'Fix #935' })]);
    const hostE = new Node('div');
    const sE = B.createBrainStage({ doc, host: hostE, now: () => at, inFocus: F, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
    sE.update([]);
    sE.update([pa('n1', 'working', { title: 'Restored pane' })]);
    eq(sE.state().activity.map((x) => x.word), ['New, Working'], 'a pane that opens after an empty first read is listed as new');
    eq(sA.state().activity, [], 'the first read is the baseline: the panes already open are not listed');
    at += 2 * MIN;
    sA.update([pa('p1', 'attention', { title: 'Build S18', lines: QUESTION_LINES }), pa('p2', 'working', { title: 'Fix #935' })]);
    at += MIN;
    sA.update([pa('p1', 'attention', { title: 'Build S18', lines: QUESTION_LINES }), pa('p3', 'working', { title: 'New lane' })]);
    const items = activity().all((n) => n.className === 'mk-activity-item').map((n) => n.textContent);
    const t1 = new Date(2026, 11, 25, 15, 6).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const t2 = new Date(2026, 11, 25, 15, 7).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    eq(items, [`${t2} · Fix #935: Closed`, `${t2} · New lane: New, Working`, `${t1} · Build S18: Needs you`], 'newest first, each with its local time, title and new state');
    const live = activity().all((n) => n.tagName === 'BUTTON' && n.attrs['data-task'] === 'p1')[0];
    assert(live, 'a live task\'s line is a button');
    eq(activity().all((n) => n.tagName === 'BUTTON' && n.attrs['data-task'] === 'p2').length, 0, 'a closed task\'s line is plain text, not a button');
    live.click();
    eq(sA.state().focusId, 'p1', 'clicking a live task\'s line opens its In-focus card');
    byId(hostA, 'makoBrainRight').children[0].all((n) => n.attrs['data-action'] === 'backToRightNow')[0].click();
    // Paused: the view stays frozen, but the changes are still recorded with their own times.
    byId(hostA, 'makoStagePause').click();
    at += MIN;
    sA.update([pa('p1', 'working', { title: 'Build S18' }), pa('p3', 'working', { title: 'New lane' })]);
    eq(activity().all((n) => n.className === 'mk-activity-item').length, 3, 'a paused view shows no new line');
    sA.find('no such task');
    eq(activity().all((n) => n.className === 'mk-activity-item').length, 3, 'nor after something else redraws the paused view (Find)');
    sA.find('');
    byId(hostA, 'makoStagePause').click();
    const t3 = new Date(2026, 11, 25, 15, 8).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    eq(activity().all((n) => n.className === 'mk-activity-item')[0].textContent, `${t3} · Build S18: Working`, 'after Resume, the change made while paused is there, with the time it happened');
    // Real size: a long day keeps the last 200 and shows 8, with the rest one click away.
    for (let i = 0; i < 210; i++) { at += MIN; sA.update([pa('p1', i % 2 ? 'working' : 'turn ended', { title: 'Build S18' }), pa('p3', 'working', { title: 'New lane' })]); }
    eq([B.ACTIVITY_KEPT, sA.state().activity.length], [200, 200], 'at most 200 changes are kept');
    const lines = () => activity().all((n) => n.className === 'mk-activity-item').length;
    eq(lines(), B.ACTIVITY_SHOWN, 'and 8 are shown');
    eq(byId(hostA, 'makoActivityMore').textContent, 'Show all 200', 'the rest are counted on the button, never silently dropped');
    byId(hostA, 'makoActivityMore').click();
    eq([lines(), byId(hostA, 'makoActivityMore').textContent, byId(hostA, 'makoActivityMore').attrs['aria-expanded']], [200, 'Show fewer', 'true'], 'a click lists every kept change');
    assert(/at most the last 200/.test(byId(hostA, 'makoActivityNote').textContent), 'and says how many are kept');
    at += MIN;
    sA.update([pa('p1', 'working', { title: 'Build S18' }), pa('p3', 'working', { title: 'New lane' })]);
    eq(lines(), 200, 'the open list stays open over a redraw');
    byId(hostA, 'makoActivityMore').click();
    eq(lines(), B.ACTIVITY_SHOWN, 'and a second click folds it');

    // Worker B's last look on b6998ee: the brain tab was hidden, and every change took the time of
    // Blue's return, with the ones in between missing. noteActivity records each as it happens.
    let away = new Date(2026, 11, 25, 14, 0).getTime();
    const hostB = new Node('div');
    const sB = B.createBrainStage({ doc, host: hostB, now: () => away, inFocus: F, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
    const pb = (status, extra) => pane('w', status, Object.assign({ title: 'Fix #935', statusSince: away, lastOutputAt: away }, extra));
    sB.noteActivity([]); // Mako starts on the control room, with no pane
    away += MIN; const opened = away; sB.noteActivity([pb('working')]);
    away += 4 * MIN; const asked = away; sB.noteActivity([pb('attention')]);
    away += 5 * MIN; const answered = away; sB.noteActivity([pb('working')]);
    eq(sB.state().tasks, [], 'recording a change draws nothing on the stage');
    away += 50 * MIN; sB.update([pb('working')]);
    eq(sB.state().activity.map((x) => [x.word, x.at]), [['New, Working', opened], ['Needs you', asked], ['Working', answered]], 'tab hidden, asked and answered, tab shown: each change is there with its own time, once');
    away += MIN; const closedAt = away; sB.noteActivity([]); away += MIN; sB.update([]); away += MIN; sB.noteActivity([]);
    eq(sB.state().activity.slice(3).map((x) => [x.word, x.at]), [['Closed', closedAt]], 'a pane closed while the tab is hidden is one "Closed" line at its own time');
    // A silence stall found late goes in at its own time, not after newer lines.
    away += MIN; const silentFrom = away; sB.noteActivity([pb('working')]);
    away += 22 * MIN; sB.noteActivity([pb('working', { lastOutputAt: silentFrom }), pane('v', 'working', { title: 'Newer', lastOutputAt: away })]);
    away += MIN; sB.noteActivity([pb('working', { lastOutputAt: silentFrom }), pane('v', 'attention', { title: 'Newer', lastOutputAt: away })]);
    const ats = sB.state().activity.map((x) => x.at);
    eq(ats, ats.slice().sort((a, b) => a - b), 'the list stays in time order');
    const tried = B.buildTask(pane('t', 'working', { failedTries: 5, lastOutputAt: NOW - 25 * MIN }), NOW);
    eq(B.activityChanges(new Map([['t', B.buildTask(pane('t', 'working'), NOW)]]), [tried], NOW).map((x) => [x.word, x.at]), [['Stalled', NOW]], 'a stall from failed tries takes the time it was seen, not the silence rule\'s');
    eq(B.activityChanges(new Map(), [B.buildTask(pane('s', 'unknown'), NOW)], NOW).map((x) => x.word), ['New'], 'a new pane with no status yet is just "New"');
    // Review run 3: a pane waiting for its usage reset is not stalled, so the "Stalled" that follows
    // the reset takes the time of the change, not 20 minutes after its last output.
    let wait = NOW; const quietSince = NOW; const resetAt = NOW + 120 * MIN;
    const sW = B.createBrainStage({ doc, host: new Node('div'), now: () => wait, inFocus: F, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
    sW.noteActivity([]);
    const pw = () => [pane('u', 'working', { title: 'Long job', lastOutputAt: quietSince, usageResetAt: wait < resetAt && wait > NOW ? resetAt : null })];
    sW.noteActivity(pw());
    for (const m of [1, 60, 119]) { wait = NOW + m * MIN; sW.noteActivity(pw()); }
    const before = wait; wait = resetAt + 5000; sW.noteActivity(pw());
    const last = sW.state().activity.slice(-1)[0];
    assert(last.word === 'Stalled' && last.at >= before, `a stall after a usage wait is the newest line, at the reset (got ${JSON.stringify([last.word, last.at - NOW])})`);
    // Yesterday's line says its day.
    away += 24 * 60 * MIN; sB.update([pb('working')]);
    const day = new Date(opened).toLocaleDateString([], { weekday: 'short' });
    byId(hostB, 'makoActivityMore').click();
    const texts = byId(hostB, 'makoActivity').all((n) => n.className === 'mk-activity-item').map((n) => n.textContent);
    assert(texts[texts.length - 1].startsWith(`${day} `), `a change from another day names the day (got ${texts[texts.length - 1]})`);
    assert(!texts[0].startsWith(`${new Date(away).toLocaleDateString([], { weekday: 'short' })} `), 'one from today does not');

    // app.js records at every status change and on the timer, whether or not the tab is on screen.
    const src = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8');
    const noteSrc = src.slice(src.indexOf('function brainNoteStatus('), src.indexOf('// Which project and branch the brain tab names'));
    assert(/brainActivityNote\(\);\s*brainRefreshSoon\(\);/.test(noteSrc), 'app.js records a changed status before it asks for a redraw');
  }
  // S18 (brief 4.1 item 7): Right now's usage bars, from S11's usage read.
  process.stdout.write('\nRight now: usage bars\n');
  {
    const S = NOW / 1000;
    const read = (five, week, extra) => Object.assign({ ok: true, state: 'ok', fiveHour: five, sevenDay: week, capturedAt: NOW - MIN }, extra || {});
    const u = B.usageRows(read({ usedPercentage: 41.4, resetsAt: S + 60 }, { usedPercentage: 12, resetsAt: S + 3 * 86400 }), NOW);
    eq(u.rows.map((r) => [r.key, r.pct, r.warn]), [['five', 41, false], ['week', 12, false]], 'two bars, 5-hour then week, with their figures');
    const sameLocalDay = new Date(NOW).toDateString() === new Date(NOW + MIN).toDateString();
    const fiveReset = u.rows[0].text.split('resets ')[1];
    assert(/^5-hour window: 41% used · resets \S/.test(u.rows[0].text) && (!sameLocalDay || fiveReset === new Date(NOW + MIN).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })), 'the 5-hour bar names its reset time, with no day when it is today here');
    const far = B.usageRows(read(null, { usedPercentage: 1, resetsAt: S + 6.5 * 86400 }), NOW).rows[1].text;
    assert(far.includes(new Date(NOW + 6.5 * 86400000).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })), 'a reset 6 days or more away names its date too');
    const weekReset = new Date((S + 3 * 86400) * 1000).toLocaleDateString([], { weekday: 'short' });
    assert(u.rows[1].text.includes(`resets ${weekReset} `), 'the week bar names its reset day and time');
    eq([u.note, u.error], ['', false], 'fresh figures under 90%: no note');
    const hot = B.usageRows(read({ usedPercentage: 93, resetsAt: S + 600 }, { usedPercentage: 140, resetsAt: S + 86400 }), NOW);
    eq(hot.rows.map((r) => [r.pct, r.warn]), [[93, true], [100, true]], 'at 90% or more the bar warns; a figure over 100 is drawn full');
    assert(hot.rows[1].text.includes('140% used'), 'and its words keep the real figure, as the chip does');
    const edge = B.usageRows(read({ usedPercentage: 90, resetsAt: S + 600 }, { usedPercentage: 89.6, resetsAt: S + 86400 }), NOW);
    eq(edge.rows.map((r) => [r.pct, r.warn]), [[90, true], [90, false]], 'exactly 90 warns; 89.6 shows 90% and does not, as the chip');
    assert(hot.note.startsWith('90% or more used'), 'and the note says what to do');
    const gone = B.usageRows(read({ usedPercentage: 80, resetsAt: S - 60 }, null), NOW);
    eq(gone.rows.map((r) => r.pct), [null, null], 'a reset window and a missing one draw no bar');
    assert(/reset; new figures come/.test(gone.rows[0].text) && /no figures$/.test(gone.rows[1].text), 'and say why in words');
    const odd = B.usageRows(read({ usedPercentage: 'x', resetsAt: S + 60 }, { usedPercentage: 5, resetsAt: S + 60 }), NOW);
    assert(odd.error === true && /usage-malformed/.test(odd.rows[0].text) && odd.rows[1].pct === 5, 'an unreadable window is an error, named; the other still shows');
    const stale = B.usageRows(read({ usedPercentage: 10, resetsAt: S + 3600 }, { usedPercentage: 10, resetsAt: S + 86400 }, { capturedAt: NOW - 40 * MIN }), NOW);
    assert(/^As of 40 min ago/.test(stale.note), 'figures over 15 minutes old say how old they are');
    eq(B.usageRows({ ok: false, reason: 'usage-file-unreadable' }, NOW), { rows: [], note: 'Usage could not be read (usage-file-unreadable).', error: true }, 'a failed read is one error line with its reason');
    eq(B.usageRows({ ok: false, reason: 'Bad <b>' }, NOW).note, 'Usage could not be read (unknown-error).', 'an odd reason is never shown as given');
    eq(B.usageRows({ ok: true, state: 'not-set-up', setupLine: 'x' }, NOW).note, 'No usage yet: set up (step 41) or wait for a Claude reply.', 'not set up, with a setup line: as the chip');
    eq(B.usageRows({ ok: true, state: 'not-set-up', setupUnavailable: 'node-not-found' }, NOW).note, 'No usage yet: Set up unavailable (node-not-found; see Logs).', 'setup unavailable names its reason, as the chip');
    eq(B.usageRows({ ok: true, state: 'not-set-up' }, NOW).note, 'No usage yet (dev copy: set up from your usual copy).', 'the dev copy, as the chip');
    eq(B.usageRows({ ok: true, state: 'weird' }, NOW), { rows: [], note: 'Usage could not be read (usage-state-unknown).', error: true }, 'an unknown state is refused, named');
    eq(B.usageRows(null, NOW).note, 'Usage: not read yet.', 'before a read: not read yet');

    const hostU = new Node('div');
    let tU = NOW;
    const su = B.createBrainStage({ doc, host: hostU, now: () => tU, inFocus: F, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
    su.update({ panes: [] });
    assert(byId(hostU, 'makoRightUsage').textContent.includes('Usage: not read yet.'), 'Right now shows the usage section before a read');
    assert(!byId(hostU, 'makoBrainRight').textContent.includes('are in the top bar'), 'the old "in the top bar" line is gone');
    su.setUsage(read({ usedPercentage: 41, resetsAt: S + 5400 }, { usedPercentage: 95, resetsAt: S + 86400 }));
    const box = byId(hostU, 'makoRightUsage');
    const meters = box.all((n) => n.attrs.role === 'meter');
    eq(meters.map((m) => [m.attrs['aria-label'], m.attrs['aria-valuenow'], m.children[0].style.width]), [['5-hour window', '41', '41%'], ['Week', '95', '95%']], 'each bar is a meter with its name and figure, filled to it');
    assert(meters[1].children[0].className.includes('mk-usage-warn') && !meters[0].children[0].className.includes('mk-usage-warn'), 'only the bar at 90% or more warns');
    assert(byId(hostU, 'makoRightUsageNote').className.includes('mk-shark-error'), 'the warning note is drawn as an error');
    const before = byId(hostU, 'makoRightUsage');
    su.setUsage(read({ usedPercentage: 41, resetsAt: S + 5400 }, { usedPercentage: 95, resetsAt: S + 86400 }));
    assert(byId(hostU, 'makoRightUsage') === before, 'the same figures again do not redraw the panel');
    tU = NOW + 5401 * 1000; // past the 5-hour reset: the same read again redraws it as reset
    su.setUsage(read({ usedPercentage: 41, resetsAt: S + 5400 }, { usedPercentage: 95, resetsAt: S + 86400 }));
    assert(byId(hostU, 'makoRightUsage') !== before && byId(hostU, 'makoRightUsage').all((n) => n.attrs.role === 'meter').length === 1 && /5-hour window: reset/.test(byId(hostU, 'makoRightUsage').textContent), 'a window passing its reset redraws with no bar and says reset');
    tU = NOW;
    su.setUsage({ ok: false, reason: 'usage-read-failed' });
    const failedBox = byId(hostU, 'makoRightUsage');
    eq(failedBox.all((n) => n.attrs.role === 'meter').length, 0, 'a failed read draws no old bars');
    assert(failedBox.textContent.includes('could not be read (usage-read-failed)') && byId(hostU, 'makoRightUsageNote').className.includes('mk-shark-error'), 'and says why, as an error');
    eq(su.state().usage.note, 'Usage could not be read (usage-read-failed).', 'state() reports the usage shown');
    const appSrc2 = require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
    assert(/brainStage\.setUsage\(usage === null \? \{ ok: false, reason: 'usage-read-failed' \} : usage\)/.test(appSrc2), 'app.js gives every 30-second usage read to the stage, a failed one as usage-read-failed');
    assert(/if \(stallWatch\) \{\n        try \{ stallWatch\.setUsage\(usage\); stallWatch\.tick\(\); \}\n        catch \(err\) \{ appendLog\(`\[stall-watch\] REFUSED: the usage tick failed/.test(appSrc2) && !/^if \(stallWatch\) \{\n  let stallBusy/m.test(appSrc2) && /\n\{\n  let stallBusy = false;/.test(appSrc2), 'the read runs even when the stall watch did not start, and a failing tick is caught and logged');
    assert(/setTimeout\(usageTick, 1500\)/.test(appSrc2), 'the first read comes 1.5 s after start-up');
    const css2 = require('fs').readFileSync(require('path').join(__dirname, 'styles.css'), 'utf8');
    assert(/\.mk-usage-fill\.mk-usage-warn\s*\{[^}]*--mk-status-needs/.test(css2), 'a warning bar uses the needs-you colour');
  }
  // S18 (brief 4.1 item 4): the work-flow strip's boxes are links that list their tasks.
  process.stdout.write('\nDOM: the work-flow strip lists each box\'s tasks in the right panel\n');
  {
    const hostW = new Node('div');
    const sW = B.createBrainStage({ doc, host: hostW, now: () => NOW, inFocus: F, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
    sW.update([
      pane('q1', 'idle', { title: 'Queued one' }),
      pane('q2', 'unknown', { title: 'Status not read' }),
      pane('w1', 'working', { title: 'Build it' }),
      pane('h1', 'working', { title: 'Held one', held: true }),
      pane('a1', 'attention', { title: 'Pick a store', lines: QUESTION_LINES, statusSince: NOW - 9 * MIN }),
      pane('e1', 'turn ended', { title: 'Finished one' }),
      pane('x1', 'exited', { title: 'Gone' }),
    ]);
    const box = (id) => byId(hostW, 'makoFlowStrip').children.filter((n) => n.attrs['data-flow'] === id)[0];
    const right = () => byId(hostW, 'makoBrainRight');
    const listed = () => (byId(hostW, 'makoFlowList') || new Node('div')).all((n) => n.attrs['data-task']).map((n) => n.attrs['data-task']);
    eq(['inbox', 'running', 'output'].map((id) => box(id).tagName), ['BUTTON', 'BUTTON', 'BUTTON'], 'each strip box is a button (a link Blue can click or Tab to)');
    eq(['inbox', 'running', 'output'].map((id) => box(id).textContent), ['Inbox–Plan not read', 'Running3', 'Output1'], 'the counts: the plan\'s ready rows (not read yet here); working, held and waiting on you; finished (an exited pane in none)');
    assert(/^Running: 3 tasks\. Click to list them/.test(box('running').getAttribute('title')), 'its hover line says what a click does');
    box('running').click();
    eq(listed(), ['a1', 'h1', 'w1'], 'Running lists its three tasks: waiting on you first, then held, then working');
    eq(box('running').getAttribute('aria-pressed'), 'true', 'and the box shows it is open');
    assert(right().textContent.startsWith('Running · 3'), 'the panel is headed with the box and its count');
    eq(byId(hostW, 'makoRightNow'), null, 'Right now gives way to the list');
    box('inbox').click();
    eq(listed(), ['q1', 'q2'], 'Inbox lists the queued panes, the unread one included');
    // The Inbox counts the plan's ready rows (#1022), so its list names them first (#1024 with it).
    assert(right().textContent.startsWith('Inbox · –Plan not read') && right().textContent.includes('Queued panes · 2'), 'with the plan not read, the list says so, then counts the queued panes under their own heading');
    sW.setRight({ ok: true, brief: { state: 'none', days: 7 }, merges: { ok: true, total: 0, items: [], sources: {} }, plan: { ok: true, at: new Date(NOW).toISOString(), total: 3, items: [{ id: 'S24', title: 'Watcher' }, { id: 'S98', title: 'Star map' }] } });
    sW.update([pane('q1', 'idle', { title: 'Queued one' }), pane('q2', 'unknown', { title: 'Status not read' }), pane('e1', 'turn ended', { title: 'Finished one' })]);
    eq([box('inbox').textContent, byId(hostW, 'makoFlowPlan').children.map((n) => n.textContent)], ['Inbox3Ready to start: S24, S98 and 1 more', ['S24: Watcher', 'S98: Star map', 'and 1 more']], 'the box and its list count the same plan rows, and the list says how many it can\'t name');
    eq(byId(hostW, 'makoPlanAge').textContent, 'When this copy of the plan is from could not be read.', 'the list says how old its copy is, or that it isn\'t known');
    eq(listed(), ['q1', 'q2'], 'with the queued panes still under them');
    eq([box('inbox').getAttribute('aria-pressed'), box('running').getAttribute('aria-pressed')], ['true', 'false'], 'one box open at a time');
    box('output').click();
    eq(listed(), ['e1'], 'Output lists the finished pane');
    // The counts and the lists agree as the panes change.
    sW.update([pane('w1', 'working', { title: 'Build it' })]);
    eq([box('output').textContent, listed().length], ['Output0', 0], 'a refresh redraws the open list with the count');
    assert(right().textContent.includes('No finished panes right now.'), 'an empty box says so, never a blank panel');
    box('output').click();
    assert(byId(hostW, 'makoRightNow') !== null && box('output').getAttribute('aria-pressed') === 'false', 'a second click on the open box goes back to Right now');
    box('running').click();
    right().all((n) => n.attrs['data-task'] === 'w1')[0].click();
    eq(right().children[0] && right().children[0].getAttribute('data-state'), 'working', 'a task in the list opens its In-focus card');
    eq(box('running').getAttribute('aria-pressed'), 'false', 'while the card covers the list, the box no longer shows as open');
    box('running').click();
    eq([listed(), sW.state().focusId], [['w1'], null], 'a click on that box brings its list back (not Right now)');
    right().all((n) => n.attrs['data-task'] === 'w1')[0].click();
    box('output').click();
    eq([byId(hostW, 'makoFlowList') && byId(hostW, 'makoFlowList').attrs['data-flow'], sW.state().focusId], ['output', null], 'a click on another box while a card is open shows that box\'s list');
    box('running').click();
    right().all((n) => n.attrs['data-task'] === 'w1')[0].click();
    right().children[0].all((n) => n.attrs['data-action'] === 'backToRightNow')[0].click();
    assert(byId(hostW, 'makoRightNow') !== null && box('running').getAttribute('aria-pressed') === 'false', 'Back to Right now on that card goes to Right now, not the list');
    box('running').click();
    box('running').focused = false;
    right().all((n) => n.attrs['data-action'] === 'flowBack')[0].click();
    assert(byId(hostW, 'makoRightNow') !== null, 'the list\'s own Back to Right now goes back');
    eq(box('running').focused, true, 'and keyboard focus goes back to the box that was open');
    eq(hostW.all((n) => n.tagName === 'BUTTON' && n.attrs['data-flow']).length, 3, 'the strip still has exactly its three boxes');
  }
  {
    const css = require('fs').readFileSync(require('path').join(__dirname, 'styles.css'), 'utf8');
    assert(/button\.mk-flow-item:focus-visible\s*\{[^}]*outline:/.test(css), 'a strip box shows keyboard focus');
  }
  process.stdout.write('\nissue #873: with a measured stage, a row is packed inside it and its lines end on the nodes\n');
  {
    // Sizes as the browser would give them: a 526 x 404 stage field (1280 wide, right panel open)
    // and 160 x 44 nodes (three of them and their gaps fit: 496 pixels). The fake DOM has none, so they are added here and taken away after.
    const sizes = { clientWidth: (n) => (n.className === 'mk-stage-field' ? 526 : 0), clientHeight: (n) => (n.className === 'mk-stage-field' ? 404 : 0),
      offsetWidth: (n) => (n.className.split(' ')[0] === 'mk-node' ? 160 : 0), offsetHeight: (n) => (n.className.split(' ')[0] === 'mk-node' ? 44 : 0) };
    for (const [k, f] of Object.entries(sizes)) Object.defineProperty(Node.prototype, k, { configurable: true, get() { return f(this); } });
    try {
      const host = new Node('div');
      const live = { w1: pane('w1', 'working', { title: 'One' }), w2: pane('w2', 'working', { title: 'Two' }), w3: pane('w3', 'working', { title: 'Three' }) };
      const stage = B.createBrainStage({ doc, host, now: () => NOW, inFocus: F, readPane: (id) => live[id] || null, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
      stage.update(Object.values(live));
      const nodes = host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'])
        .map((n) => ({ id: n.attrs['data-task'], l: (parseFloat(n.style.left) / 100) * 526, t: (parseFloat(n.style.top) / 100) * 404, tr: n.style.transform }))
        .sort((a, b) => a.l - b.l);
      const box = JSON.stringify(nodes.map((n) => [n.id, Math.round(n.l), Math.round(n.l + 160)]));
      eq(nodes.length, 3, 'three nodes in one row');
      assert(nodes.every((n) => n.tr === 'none' && n.l >= -0.1 && n.l + 160 <= 526.1 && n.t >= -0.1 && n.t + 44 <= 404.1), `each node is inside the stage, placed by its measured box (${box})`);
      assert(nodes.every((n, i) => !i || n.l >= nodes[i - 1].l + 160 + B.NODE_GAP - 0.1), `and no node covers its neighbour (${box})`);
      const lines = byId(host, 'makoStageLines').children;
      assert(lines.length === 3 && nodes.every((n) => lines.some((l) => Math.abs((parseFloat(l.attrs.x2) / 100) * 526 - (n.l + 80)) < 0.1 && Math.abs((parseFloat(l.attrs.y2) / 100) * 404 - (n.t + 22)) < 0.1)),
        `each line from the shark ends on its node's centre (${lines.map((l) => `${l.attrs.x2},${l.attrs.y2}`).join(' ')})`);
    } finally {
      for (const k of Object.keys(sizes)) delete Node.prototype[k];
    }
  }
  process.stdout.write('\nissue #873: a row too wide for the stage narrows its nodes, so none covers another (E2E item 5)\n');
  {
    // 200-pixel nodes, three in a row on 526 pixels (616 with gaps): each is narrowed to 170, and a
    // node's measured width follows its max-width, as the browser's would.
    const width = (n) => { const m = parseFloat(n.style && n.style.maxWidth); return Number.isFinite(m) ? Math.min(200, m) : 200; };
    const sizes = { clientWidth: (n) => (n.className === 'mk-stage-field' ? 526 : 0), clientHeight: (n) => (n.className === 'mk-stage-field' ? 404 : 0),
      offsetWidth: (n) => (n.className.split(' ')[0] === 'mk-node' ? width(n) : 0), offsetHeight: (n) => (n.className.split(' ')[0] === 'mk-node' ? 44 : 0) };
    for (const [k, f] of Object.entries(sizes)) Object.defineProperty(Node.prototype, k, { configurable: true, get() { return f(this); } });
    try {
      const host = new Node('div');
      const live = { w1: pane('w1', 'working', { title: 'One' }), w2: pane('w2', 'working', { title: 'Two' }), w3: pane('w3', 'working', { title: 'Three' }) };
      const stage = B.createBrainStage({ doc, host, now: () => NOW, inFocus: F, readPane: (id) => live[id] || null, onKeys: () => Promise.resolve({ ok: true }), onOpenPane: () => {} });
      stage.update(Object.values(live));
      const nodes = host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task'])
        .map((n) => ({ mw: n.style.maxWidth, w: width(n), l: (parseFloat(n.style.left) / 100) * 526 }))
        .sort((a, b) => a.l - b.l);
      const box = JSON.stringify(nodes.map((n) => [Math.round(n.l), Math.round(n.l + n.w)]));
      eq(nodes.map((n) => n.mw), ['170px', '170px', '170px'], 'each node of the overflowing row is narrowed to 170 pixels');
      assert(nodes.every((n, i) => n.l >= -0.1 && n.l + n.w <= 526.1 && (!i || n.l >= nodes[i - 1].l + nodes[i - 1].w + B.NODE_GAP - 0.1)), `inside the stage and none covers its neighbour, so each centre is its own node's (${box})`);
      // Fewer panes later: the narrowing is undone, so the nodes get their own width back.
      stage.update([live.w1]);
      const one = host.all((n) => n.className.split(' ')[0] === 'mk-node' && n.attrs['data-task']);
      eq(one.map((n) => n.style.maxWidth), [''], 'a row that fits again is not narrowed');
    } finally {
      for (const k of Object.keys(sizes)) delete Node.prototype[k];
    }
  }

  // S81 (design brief 4.1 item 6): the suggestion chips above the message box.
  process.stdout.write('\nsuggestion chips above the message box\n');
  {
    const plan = { ok: true, total: 2, items: [{ id: 'S90', title: 'Brain memory engine' }, { id: 'S98', title: 'Star map' }], at: null };
    const briefC = { state: 'ok', date: '2026-12-23', head: ['Brief first.'], rest: [], cut: 0 };
    const summaryC = { state: 'ok', date: '2026-12-22', head: ['Merged: #741.'], rest: ['Waits on you'], cut: 0 };
    const all = { brief: briefC, summary: summaryC, plan };
    const ids = (r, can) => B.suggestions(r, can).map((x) => x.id);
    eq(ids(null, { send: true, speak: true }), [], 'nothing read yet: no chip');
    eq(ids(all, { send: true, speak: true }), ['start', 'summary', 'aloud'], 'all three, in the brief\'s order');
    eq(ids(all, {}), ['summary'], 'no Send and no voice: only the chip that works');
    eq(ids({ brief: { state: 'none', days: 7 }, summary: { state: 'error', reason: 'x', detail: '' }, plan: { ok: false, total: 0, items: [], reason: 'x' } }, { send: true, speak: true }), [], 'a missing or unread note or plan gives no chip');
    eq(ids({ plan: { ok: true, total: 0, items: [] } }, { send: true }), [], 'no row ready: no Start');
    const hostC = new Node('div');
    const said = []; let stops = 0; let closed = 0; let speakFails = false;
    const live = { w1: pane('w1', 'working', { title: 'One' }) };
    const sC = B.createBrainStage({ doc, host: hostC, now: () => NOW, inFocus: F, readPane: (id) => live[id] || null, onKeys: () => ({ ok: true }), onOpenPane: () => {},
      onSpeak: (t) => { if (speakFails) throw new Error('voice-engine-failed'); said.push(t); return new Promise(() => {}); }, onStopSpeak: () => { stops += 1; },
      onCloseKnows: () => { closed += 1; sC.knowsHost.hidden = true; } });
    const chip = (id) => byAttr(hostC, 'data-suggest', id)[0];
    const row = byId(hostC, 'makoSuggest');
    eq([row.hidden, chip('start').hidden, chip('summary').hidden, chip('aloud').hidden], [true, true, true, true], 'before the first read the row is not there');
    const convo = byId(hostC, 'makoConvo');
    eq(convo.children.indexOf(row), convo.children.indexOf(byId(hostC, 'makoMessageBox')) - 1, 'the row sits right above the message box');
    const data = { ok: true, brief: briefC, summary: summaryC, plan, merges: { ok: true, total: 0, items: [], sources: {} } };
    eq(sC.setRight(data), true, 'the answer is taken');
    eq([row.hidden, chip('start').hidden, chip('summary').textContent, chip('aloud').textContent], [false, true, 'Evening summary', 'Read the brief aloud'], 'Start is not offered while Send is off');
    // The summary, with a card in the panel and "What Mako knows" over it.
    sC.update([live.w1]); sC.focusTask('w1'); sC.knowsHost.hidden = false;
    assert(byId(hostC, 'makoRightSummary') === null, 'a card covers the summary');
    const kept = chip('summary');
    chip('summary').click();
    eq([closed, sC.state().focusId, byId(hostC, 'makoSummaryRest') !== null], [1, null, true], 'the chip closes both and opens the whole summary');
    assert(byId(hostC, 'makoSummaryMore').focused === true && chip('summary') === kept, 'the keyboard goes to its button; the chip is the same element after a redraw');
    // Read aloud: the same read as the panel's own button, then the chip stops it.
    sC.focusTask('w1');
    chip('aloud').click();
    eq([said, sC.state().focusId], [['Morning brief, 2026-12-23.\n\nBrief first.'], 'w1'], 'the chip reads the brief once; the card in the panel stays');
    eq(chip('aloud').textContent, 'Stop reading', 'and becomes Stop');
    chip('aloud').click();
    eq([stops, said.length, chip('aloud').textContent], [1, 1, 'Read the brief aloud'], 'a second click stops it');
    speakFails = true; chip('aloud').click();
    eq([byId(hostC, 'makoSuggestNote').textContent, chip('aloud').textContent], ['Not read aloud (voice-engine-failed). The log says more.', 'Read the brief aloud'], 'a voice that fails is said beside the chip, which offers it again');
    speakFails = false; chip('aloud').click(); chip('aloud').click();
    eq(byId(hostC, 'makoSuggestNote').textContent, '', 'and a read that works clears it');
    // Start, once Send works (the Composer pane's part turns it on): it writes, and never sends.
    byId(hostC, 'makoMessageSend').disabled = false; sC.update([live.w1]);
    const box = byId(hostC, 'makoMessageInput');
    let submits = 0; byId(hostC, 'makoMessageBox').addEventListener('submit', () => { submits += 1; });
    eq([chip('start').hidden, chip('start').textContent], [false, 'Start S90'], 'with Send on, the plan\'s first ready row is offered');
    chip('start').click();
    eq([box.value, box.focused, submits], ['Start S90: Brain memory engine', true, 0], 'a click writes it in the box, puts the keyboard there and sends nothing');
    chip('start').click();
    eq(box.value, 'Start S90: Brain memory engine', 'a second click does not write it twice');
    box.value = 'Do this first.\n'; chip('start').click();
    eq(box.value, 'Do this first.\nStart S90: Brain memory engine', 'Blue\'s own words stay, with it on a line below');
    // A chip that goes while the keyboard is on it leaves the keyboard in the box.
    box.focused = false; doc.activeElement = chip('summary');
    sC.setRight(Object.assign({}, data, { summary: { state: 'none', days: 7 } }));
    doc.activeElement = undefined;
    eq([chip('summary').hidden, box.focused], [true, true], 'a chip that goes hands the keyboard to the box');
    assert(/onCloseKnows: \(\) => knowsToggle\(false\),/.test(require('fs').readFileSync(require('path').join(__dirname, 'app.js'), 'utf8')), 'app.js closes "What Mako knows" for the chips');
  }
  await new Promise((r) => setImmediate(r));
  process.stdout.write(`\nbrain-stage: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})();
