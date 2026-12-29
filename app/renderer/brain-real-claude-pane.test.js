'use strict';
// Run: node app/renderer/brain-real-claude-pane.test.js
// Audit fix (b), Blue's "57 yes" (2026-12-27): the brain tab reads real Claude panes right.
// The fixtures are real Claude Code 2.1.358 screens captured from tmux (120 or 84 columns, 40 rows),
// with the folder path replaced by a made-up one.
// They go through the same path the app uses: rows -> screenLines (with the pane parser's own
// isChrome) -> buildTask, so "Latest" and Ctrl+F see what the agent last said, not the footer.

const fs = require('node:fs');
const path = require('node:path');
const B = require('./brain-stage');
const { isChrome } = require('./pty-parser');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const NOW = Date.UTC(2026, 11, 27, 20, 0, 0);
const MIN = 60000;
// The rows as xterm gives them to the app. On Windows a row that fills the pane's whole width makes
// xterm mark the NEXT row as wrapped (Mako main, 2026-12-28, real panes), so by default a row after
// a full-width one carries that mark; { marks: false } is the tmux/Linux shape, with none.
function rowsOf(text, cols, marks) {
  const all = text.replace(/\r/g, '').split('\n');
  return all.map((t, i) => ({ text: t, wrapped: marks !== false && i > 0 && [...all[i - 1]].length >= cols }));
}
function readFixture(name) { return fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'); }
function screen(name, cols, marks) { return B.screenLines(rowsOf(readFixture(name), cols || 120, marks), { isChrome }); }
// A made-up screen: the given lines, then Claude's input box with its rules, `typed` in it and `under` below it.
function boxed(above, typed, under, cols) {
  const rule = '─'.repeat(cols || 84);
  return B.screenLines(rowsOf(above.concat([rule, `❯\u00a0${typed || ''}`, rule], under || ['  ⏸ manual mode on · ? for shortcuts']).join('\n'), cols || 84), { isChrome });
}
const plain = (lines) => B.screenLines(rowsOf(lines.join('\n'), 84), { isChrome }); // read as the app reads it; no Claude input box in it
const pane = (id, status, scr, extra) => Object.assign({ id, title: `Task ${id}`, repo: 'demo-app', role: 'builder', status,
  statusSince: NOW - 5 * MIN, lastOutputAt: NOW - MIN, lines: scr.lines, inputAt: scr.inputAt }, extra || {});

process.stdout.write('\nthe fixtures are a real Claude screen, footer included\n');
const ended = screen('claude-pane-turn-ended.txt');
const working = screen('claude-pane-working.txt');
{
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-pane-turn-ended.txt'), 'utf8');
  assert(/\? for shortcuts/.test(raw) && /^❯\u00a0\r?$/m.test(raw), 'the turn-ended screen has Claude\'s input line ("❯" and a no-break space) and its footer');
  assert(/esc to interrupt/.test(fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-pane-working.txt'), 'utf8')), 'the working screen has the working footer');
  assert(!/\/tmp\/|\/home\/|Users\\(?!example)/.test(raw), 'no real folder path in the fixture');
}

process.stdout.write('\n"Latest" is what the agent last said, not Claude\'s footer\n');
{
  const t = B.buildTask(pane('a', 'turn ended', ended), NOW);
  eq(t.latest, 'Second, the PR is ready for review.', 'a finished pane: its reply\'s last line');
  const w = B.buildTask(pane('b', 'working', working), NOW);
  assert(/Sea stars$/.test(w.latest), `a working pane: the last line of the text it is writing (got ${JSON.stringify(w.latest)})`);
  assert(!/for shortcuts|esc to interrupt|mode on|Working…|Churned/.test(t.latest + w.latest), 'neither is a footer or a spinner line');
  const latest = (scr) => B.latestLine(scr.lines, scr.inputAt);
  eq(latest(boxed(['● Done: three files changed.', '', '✻ Baked for 2m 3s'], '', ['  ⏵⏵ accept edits on (shift+tab to cycle)'])), 'Done: three files changed.',
    'an accept-edits footer and a one-line reply: the reply, without its bullet');
  eq(latest(boxed(['● Short answer.'], 'half-typed words Blue has not sent')), 'Short answer.', 'words in Claude\'s input line are not the agent\'s latest line');
  eq(latest(plain(['PS C:\\demo> npm test', '12 passed'])), '12 passed', 'a shell pane with no Claude input box: its last line, as before');
  eq(latest(plain(['● Text', '❯ a line that is not in a box', 'last'])), 'last', 'a "❯" line outside Claude\'s box is output');
  eq(latest(boxed(['● Reading the notes.', '', '✻ Working… (7s · ↓ 207 tokens)', '  ⎿  Tip: Use /btw to ask a side question'])), 'Reading the notes.', 'a tip under the spinner is not the latest line');
  eq(latest(boxed(['● Reading the notes.', '', '✶ Writing essay two… (1m 4s · ↓ 2.1k tokens)', '  ⎿  ✔ Read notes', '     ◼ Write essay', '     ◻ Check essay', '     ◻ Send it'])), 'Reading the notes.', 'nor is a to-do list under it');
  eq(latest(boxed(['● Here is the code:', `${' '.repeat(20)}return x;`, '', '✻ Baked for 3s · done 8:13 AM'])), 'return x;', 'a deeply indented last line of the reply is still the latest line');
  eq(latest(boxed(['  the banner', `${' '.repeat(60)}◐ medium · /effort`])), 'the banner', 'a hint set to the right just above the box is not');
  eq(latest(boxed(['● First reply.', '✻ Baked for 3s · done 8:13 AM', '❯ And the next?', '● Second reply', '  goes on here'])), 'goes on here', 'an earlier turn\'s spinner line cuts nothing of the reply after it');
  eq(latest(boxed(['● Bash(sleep 25)', '  ⎿  $ sleep 25 (5s)', '     (ctrl+b twice to run in background)', '', '· Working… (5s · ↓ 51 tokens)'])), '⎿  $ sleep 25 (5s)', 'a key hint under a running command is not it either');
  eq(B.latestLine([]), '', 'no lines: empty');
}

process.stdout.write('\nCtrl+F finds a pane by what the agent said\n');
{
  const tasks = [B.buildTask(pane('a', 'turn ended', ended), NOW), B.buildTask(pane('b', 'working', working), NOW)];
  eq(B.findTasks(tasks, 'ready for review').map((x) => x.id), ['a'], 'words from the finished pane\'s reply find it');
  eq(B.findTasks(tasks, 'sea stars').map((x) => x.id), ['b'], 'words from the working pane\'s text find it');
  eq(B.findTasks(tasks, 'for shortcuts').map((x) => x.id), [], 'the footer finds nothing');
}

process.stdout.write('\na finished pane stays finished when Claude\'s idle reminder comes\n');
{
  // Claude Code sends its `Notification` hook about a minute after a turn ends with no input
  // (docs/NEEDS-YOU-ALERTS.md); Mako's status protocol can't tell it from a question, so the brain
  // tab reads the screen: no menu on screen after a turn ended means it is that reminder.
  const s1 = B.nextStatus(null, { state: 'turn ended' });
  const s2 = B.nextStatus(s1, { state: 'attention' });
  assert(s2 && s2.afterEnd === true, 'attention right after turn ended is marked as coming after the turn\'s end');
  const t = B.buildTask(pane('a', 'attention', ended, { afterEnd: true }), NOW);
  eq([t.state, t.word], ['ended', 'Turn ended'], 'with no menu on screen it stays "Turn ended", never "Needs you"');
  eq(t.latest, 'Second, the PR is ready for review.', 'and keeps its latest line');
  const fresh = B.nextStatus(B.nextStatus(null, { state: 'idle' }), { state: 'attention' });
  assert(fresh && fresh.afterEnd === true, 'the same reminder on a new pane nobody has typed to yet is marked too');
  const q = B.buildTask(pane('q', 'attention', fresh ? ended : plain([]), { afterEnd: true }), NOW);
  eq(q.state, 'ended', 'a pane that ended and got the reminder is not counted as needing Blue');
  const idleFresh = B.buildTask(pane('i', 'attention', boxed(['  a banner line']), { afterEnd: true, afterEndFrom: 'idle' }), NOW);
  eq([idleFresh.state, idleFresh.word], ['idle', 'Queued'], 'a new pane with the reminder goes back to its own word, "Queued"');
  // A real menu on screen always needs Blue, whatever came before.
  const menu = plain(ended.lines.slice(0, ended.inputAt).concat(['Which store should the history use?', '❯ 1. Adapter', '  2. Port']));
  const m = B.buildTask(pane('m', 'attention', menu, { afterEnd: true }), NOW);
  eq([m.state, m.word], ['needs', 'Needs you'], 'a menu on screen after the turn ended still needs Blue');
  assert(m.prompt && m.prompt.options.length === 2, 'and its card has the menu');
  // During a turn (working -> attention) nothing changes: a permission prompt or a question.
  const w1 = B.nextStatus(null, { state: 'working' });
  const w2 = B.nextStatus(w1, { state: 'attention' });
  assert(w2 && w2.afterEnd !== true, 'attention during a turn is not marked');
  const n = B.buildTask(pane('n', 'attention', ended, { afterEnd: w2 && w2.afterEnd === true }), NOW);
  eq(n.state, 'needs', 'and needs Blue even with no menu read off the screen');
  // A new turn clears the mark.
  const w3 = B.nextStatus(B.nextStatus(s2, { state: 'working' }), { state: 'attention' });
  assert(w3 && w3.afterEnd !== true, 'after working again, a new attention is a real one');
  // Every other screen after the turn ended stays "Needs you" (review run 1).
  const stays = (label, lines) => {
    const x = B.buildTask(pane('x', 'attention', Array.isArray(lines) ? plain(lines) : lines, { afterEnd: true }), NOW);
    eq([x.state, x.word], ['needs', 'Needs you'], label);
  };
  stays('a shell or Codex pane with no Claude input line stays "Needs you"', ['PS C:\\demo> npm test', '12 passed']);
  stays('a pane with nothing read stays "Needs you"', []);
  stays('a "❯" line outside a box stays "Needs you"', ['❯\u00a0', 'a', 'b']);
  stays('Claude\'s REAL question menu (choices with description lines) stays "Needs you"', screen('claude-pane-question-120.txt'));
  stays('and so does one with no wrap marks', screen('claude-pane-question-120.txt', 120, false));
  stays('a menu drawn under an old copy of the input box stays "Needs you"', boxed(['● Done.'], '', readFixture('claude-pane-question-120.txt').split('\n').slice(-16)));
  const seven = ['Pick one', '❯ 1. A', '  2. B', '  3. C', '  4. D', '  5. E', '  6. F', '  7. G'];
  assert(B.readPrompt(seven) === null, 'a 7-option menu is one readPrompt refuses');
  stays('so a menu readPrompt refuses, whatever its length, stays "Needs you"', seven);
  stays('a menu split by description lines stays "Needs you"', ['Pick', '❯ 1. Option A', '    what A does', '  2. Option B', '    what B does']);
  // The box on screen, whatever is in it or under it: the reminder, never "Needs you".
  const reminder = (label, scr) => { const x = B.buildTask(pane('x', 'attention', scr, { afterEnd: true }), NOW); eq([x.state, x.word], ['ended', 'Turn ended'], label); };
  for (const marks of [true, false]) {
    const w = marks ? 'with Windows\' wrap marks' : 'with none';
    reminder(`a finished pane at 120 columns, ${w}`, screen('claude-pane-turn-ended.txt', 120, marks));
    reminder(`at 84 columns, ${w}`, screen('claude-pane-ended-84.txt', 84, marks));
    reminder(`a renamed session, its name in the rule above the box, ${w}`, screen('claude-pane-named-120.txt', 120, marks));
    reminder(`the shortcuts list open, nine lines under the box, ${w}`, screen('claude-pane-shortcuts-84.txt', 84, marks));
  }
  reminder('a grey placeholder in the box', boxed(['● Done.'], 'Try "how does brain-stage.js work?"'));
  reminder('grey suggested text, or half-typed words', boxed(['● Done.'], 'run the tests again'));
  reminder('a numbered list typed in the box', boxed(['● Done.'], '1. fix the bug\n  2. add a test'));
  assert(B.buildTask(pane('x', 'attention', boxed(['● Done.'], '1. fix the bug\n  2. add a test')), NOW).prompt === null, 'and it never becomes a card with answer buttons');
  reminder('a numbered message Blue already sent, just above a short reply', boxed(['❯ 1. fix the bug', '  2. add a test', '', '● Done.', '', '✻ Baked for 3s · done 8:13 AM']));
  reminder('typed text over two rows', boxed(['● Done.'], 'one long line\n  and its second row'));
  const fr = B.buildTask(pane('f', 'attention', ended, { afterEnd: true, receiptOutcome: 'failed' }), NOW);
  eq([fr.state, fr.word], ['ended', 'Failed'], 'a turn that ended with a failed receipt still says "Failed" after the reminder');
  // A held pane stays held whatever the reminder does.
  const h = B.buildTask(pane('h', 'attention', ended, { afterEnd: true, held: true }), NOW);
  eq(h.state, 'held', 'a held pane with the idle reminder shows "Held by Blue"');
  // The time: the turn's end for the reminder; the attention's own time for a real menu.
  const r = B.buildTask(pane('r', 'attention', ended, { afterEnd: true, statusSince: NOW - MIN, afterEndSince: NOW - 3 * MIN }), NOW);
  eq([r.since, r.waitingMin], [NOW - 3 * MIN, 3], 'the idle reminder keeps the turn\'s end as the pane\'s time');
  const rm = B.buildTask(pane('rm', 'attention', menu, { afterEnd: true, statusSince: NOW - MIN, afterEndSince: NOW - 3 * MIN }), NOW);
  eq([rm.since, rm.waitingMin], [NOW - MIN, 1], 'a real menu after the turn ended counts from when it came');
  // Repeated heartbeats of the same attention change nothing, so the mark and its time stay.
  eq(B.nextStatus(s2, { state: 'attention' }), null, 'the same attention again: no change');
}

process.stdout.write('\na command Blue allowed late: the status still waits, the screen shows it runs (#1153)\n');
{
  // Real Claude Code 2.1.358 screens (tmux), one turn: the request, the command running, stopped by Esc.
  const late = (scr, extra) => B.buildTask(pane('l', 'attention', scr, Object.assign({ running: scr.running === true }, extra || {})), NOW);
  const keys = (t) => B.keysForAction('interrupt', t, '', '');
  for (const cols of [120, 84]) for (const marks of [true, false]) {
    const t = late(screen(`claude-pane-allowed-running-${cols}.txt`, cols, marks));
    eq([t.state, t.word, t.prompt], ['working', 'Working', null], `the command runs: Working, at ${cols} columns, ${marks ? 'with' : 'without'} Windows' wrap marks`);
    eq(keys(t), { ok: true, keys: '\u001b' }, 'and Interrupt sends its Esc');
  }
  const asks = late(screen('claude-pane-permission-120.txt'));
  eq([asks.state, asks.prompt && asks.prompt.kind], ['needs', 'permission'], 'the request itself is a red permission card');
  eq(keys(asks).reason, 'not-working', 'and Interrupt sends it nothing (Esc would answer it)');
  const same = (label, scr, extra) => { const x = late(scr, extra); eq([x.state, keys(x).reason], ['needs', 'not-working'], label); };
  same('stopped by Esc, it waits on Blue', screen('claude-pane-interrupted-120.txt'));
  same('a real question menu waits on Blue', screen('claude-pane-question-120.txt'));
  same('a request drawn under an old copy of the running screen waits on Blue',
    boxed(['✽ Working… (6s · ↓ 5 tokens)'], '', readFixture('claude-pane-permission-120.txt').trimEnd().split('\n').slice(-20)));
  same('a finished turn\'s line is no spinner', boxed(['● Done.', '', '✻ Baked for 2m 3s']));
  same('an earlier turn\'s spinner above a newer reply or prompt is not this turn\'s', boxed(['✽ Working… (6s)', '❯ and the next', '● Done.']));
  same('the agent\'s own indented words never count', boxed(['● Look:', '  ✽ Working… (6s)']));
  same('nor a spinner line with no Claude input box', plain(['✽ Working… (6s)', '12 passed']));
  const after = late(screen('claude-pane-allowed-running-120.txt'), { afterEnd: true });
  eq(after.state, 'ended', 'an attention after a turn\'s end keeps "Turn ended", as before');
  eq(late(screen('claude-pane-allowed-running-120.txt'), { held: true }).state, 'held', 'a held pane stays held');
  eq(late(screen('claude-pane-allowed-running-120.txt'), { lastOutputAt: NOW - 21 * MIN }).word, 'Stalled', 'and the stall watch covers it like any working pane');
}

process.stdout.write('\nrows with Windows\' wrap marks\n');
{
  const raw = rowsOf(readFixture('claude-pane-turn-ended.txt'), 120);
  assert(raw.some((r) => r.wrapped && /^❯/.test(r.text)), 'the "❯" row carries the wrap mark, as on Windows');
  eq(screen('claude-pane-turn-ended.txt', 120), screen('claude-pane-turn-ended.txt', 120, false), '120 columns: the marks change nothing that is read');
  eq(screen('claude-pane-ended-84.txt', 84), screen('claude-pane-ended-84.txt', 84, false), '84 columns: the same');
  const l84 = screen('claude-pane-ended-84.txt', 84);
  eq(B.latestLine(l84.lines, l84.inputAt), '- [x] Poem three', '84 columns: "Latest" is the reply\'s last line');
  const named = screen('claude-pane-named-120.txt', 120);
  assert(/^⎿\s+Session renamed to: my-task$/.test(B.latestLine(named.lines, named.inputAt)), 'neither a session name in the rule nor a hint set to the right above it is the latest line');
  const cmd = 'x'.repeat(84);
  eq(B.screenLines([{ text: cmd }, { text: '─'.repeat(84), wrapped: true }, { text: 'tail', wrapped: true }], { isChrome }).lines, [`${cmd}${'─'.repeat(84)}tail`],
    'a long command that holds a run of rule characters is still joined whole');
}

process.stdout.write('\nthe app passes the mark to the brain tab\n');
{
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert(/afterEnd: next\.afterEnd === true/.test(app) && /afterEndFrom: next\.afterEndFrom/.test(app), 'app.js stores afterEnd and where it came from with the pane\'s status');
  assert(/afterEnd: !!\(s && s\.afterEnd\)/.test(app) && /afterEndFrom: s && s\.afterEndFrom/.test(app), 'and brainInput hands them to buildTask');
  assert(/lines: screen\.lines, linesTruncated: screen\.truncated, inputAt: screen\.inputAt,/.test(app), 'with where Claude\'s input box is');
  assert(/const afterEndSince = next\.afterEnd === true && prev && typeof prev\.since === 'number' \? prev\.since : null;/.test(app)
    && /afterEndSince: s \? s\.afterEndSince : null/.test(app), 'the turn\'s end is stored with the mark and passed on');
}

process.stdout.write('\nno builders\' row code on the brain tab\'s conversation lines\n');
{
  const src = fs.readFileSync(path.join(__dirname, 'brain-stage.js'), 'utf8');
  for (const id of ['convoNote', 'sendNote']) {
    const m = new RegExp(`const ${id} = h\\(doc, 'p', 'mk-meta', '((?:[^'\\\\]|\\\\.)*)'`).exec(src);
    assert(m && !/\bS\d{2,3}\b/.test(m[1]), `${id}'s text names no plan row`);
  }
  const t = /send\.setAttribute\('title', '((?:[^'\\]|\\.)*)'\)/.exec(src);
  assert(t && !/\bS\d{2,3}\b/.test(t[1]), 'nor does the Send button\'s tooltip');
}

process.stdout.write(`\nbrain-real-claude-pane: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
