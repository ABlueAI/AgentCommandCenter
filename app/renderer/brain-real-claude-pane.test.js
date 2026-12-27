'use strict';
// Run: node app/renderer/brain-real-claude-pane.test.js
// Audit fix (b), Blue's "57 yes" (2026-12-27): the brain tab reads real Claude panes right.
// The two fixtures are a real Claude Code 2.1.358 screen captured from tmux (120 x 40), with the
// folder path replaced by a made-up one: one after a turn ended, one while a turn was working.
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
function screen(name) {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
  return B.screenLines(text.split('\n').map((t) => ({ text: t, wrapped: false })), { isChrome });
}
const pane = (id, status, lines, extra) => Object.assign({ id, title: `Task ${id}`, repo: 'demo-app', role: 'builder', status,
  statusSince: NOW - 5 * MIN, lastOutputAt: NOW - MIN, lines }, extra || {});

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
  const t = B.buildTask(pane('a', 'turn ended', ended.lines), NOW);
  eq(t.latest, 'Second, the PR is ready for review.', 'a finished pane: its reply\'s last line');
  const w = B.buildTask(pane('b', 'working', working.lines), NOW);
  assert(/Sea stars$/.test(w.latest), `a working pane: the last line of the text it is writing (got ${JSON.stringify(w.latest)})`);
  assert(!/for shortcuts|esc to interrupt|mode on|Working…|Churned/.test(t.latest + w.latest), 'neither is a footer or a spinner line');
  eq(B.latestLine(['● Done: three files changed.', '', '✻ Baked for 2m 3s', '❯\u00a0', '  ⏵⏵ accept edits on (shift+tab to cycle)']), 'Done: three files changed.',
    'an accept-edits footer and a one-line reply: the reply, without its bullet');
  eq(B.latestLine(['● Short answer.', '❯ half-typed words Blue has not sent', '  ? for shortcuts']), 'Short answer.',
    'words typed in Claude\'s input line are not the agent\'s latest line');
  eq(B.latestLine(['PS C:\\demo> npm test', '12 passed']), '12 passed', 'a shell pane with no Claude input line: its last line, as before');
  eq(B.latestLine(['  1. a numbered line', '❯ not a footer', 'more output', 'and more', 'still more', 'line six', 'line seven']), 'line seven',
    'a "❯" line far above the bottom is output, not Claude\'s input line');
  eq(B.latestLine([]), '', 'no lines: empty');
}

process.stdout.write('\nCtrl+F finds a pane by what the agent said\n');
{
  const tasks = [B.buildTask(pane('a', 'turn ended', ended.lines), NOW), B.buildTask(pane('b', 'working', working.lines), NOW)];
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
  const t = B.buildTask(pane('a', 'attention', ended.lines, { afterEnd: true }), NOW);
  eq([t.state, t.word], ['ended', 'Turn ended'], 'with no menu on screen it stays "Turn ended", never "Needs you"');
  eq(t.latest, 'Second, the PR is ready for review.', 'and keeps its latest line');
  const fresh = B.nextStatus(B.nextStatus(null, { state: 'idle' }), { state: 'attention' });
  assert(fresh && fresh.afterEnd === true, 'the same reminder on a new pane nobody has typed to yet is marked too');
  const q = B.buildTask(pane('q', 'attention', fresh ? ended.lines : [], { afterEnd: true }), NOW);
  eq(q.state, 'ended', 'a pane that ended and got the reminder is not counted as needing Blue');
  const idleFresh = B.buildTask(pane('i', 'attention', ['❯\u00a0', '  ? for shortcuts'], { afterEnd: true, afterEndFrom: 'idle' }), NOW);
  eq([idleFresh.state, idleFresh.word], ['idle', 'Queued'], 'a new pane with the reminder goes back to its own word, "Queued"');
  // A real menu on screen always needs Blue, whatever came before.
  const menu = ended.lines.concat(['Which store should the history use?', '❯ 1. Adapter', '  2. Port']);
  const m = B.buildTask(pane('m', 'attention', menu, { afterEnd: true }), NOW);
  eq([m.state, m.word], ['needs', 'Needs you'], 'a menu on screen after the turn ended still needs Blue');
  assert(m.prompt && m.prompt.options.length === 2, 'and its card has the menu');
  // During a turn (working -> attention) nothing changes: a permission prompt or a question.
  const w1 = B.nextStatus(null, { state: 'working' });
  const w2 = B.nextStatus(w1, { state: 'attention' });
  assert(w2 && w2.afterEnd !== true, 'attention during a turn is not marked');
  const n = B.buildTask(pane('n', 'attention', ended.lines, { afterEnd: w2 && w2.afterEnd === true }), NOW);
  eq(n.state, 'needs', 'and needs Blue even with no menu read off the screen');
  // A new turn clears the mark.
  const w3 = B.nextStatus(B.nextStatus(s2, { state: 'working' }), { state: 'attention' });
  assert(w3 && w3.afterEnd !== true, 'after working again, a new attention is a real one');
  // Every other screen after the turn ended stays "Needs you" (review run 1).
  const stays = (label, lines) => {
    const x = B.buildTask(pane('x', 'attention', lines, { afterEnd: true }), NOW);
    eq([x.state, x.word], ['needs', 'Needs you'], label);
  };
  stays('a shell or Codex pane with no Claude input line stays "Needs you"', ['PS C:\\demo> npm test', '12 passed']);
  stays('a pane with nothing read stays "Needs you"', []);
  stays('a "❯" line far above the bottom stays "Needs you"', ['❯\u00a0', 'a', 'b', 'c', 'd', 'e']);
  stays('words typed in the input line stay "Needs you"', ['● Done.', '❯ half-typed words', '  ? for shortcuts']);
  const seven = ['Pick one', '❯ 1. A', '  2. B', '  3. C', '  4. D', '  5. E', '  6. F', '  7. G'];
  assert(B.readPrompt(seven) === null, 'a 7-option menu is one readPrompt refuses');
  stays('so a menu readPrompt refuses, with its cursor row near the bottom, stays "Needs you"', seven);
  stays('a menu split by description lines stays "Needs you"', ['Pick', '❯ 1. Option A', '    what A does', '  2. Option B', '    what B does']);
  eq(B.latestLine(['Pick one', '❯ 1. A', '  2. B']), '2. B', 'a menu\'s cursor row is not Claude\'s input line for "Latest" either');
  const fr = B.buildTask(pane('f', 'attention', ended.lines, { afterEnd: true, receiptOutcome: 'failed' }), NOW);
  eq([fr.state, fr.word], ['ended', 'Failed'], 'a turn that ended with a failed receipt still says "Failed" after the reminder');
  // A held pane stays held whatever the reminder does.
  const h = B.buildTask(pane('h', 'attention', ended.lines, { afterEnd: true, held: true }), NOW);
  eq(h.state, 'held', 'a held pane with the idle reminder shows "Held by Blue"');
  // The time: the turn's end for the reminder; the attention's own time for a real menu.
  const r = B.buildTask(pane('r', 'attention', ended.lines, { afterEnd: true, statusSince: NOW - MIN, afterEndSince: NOW - 3 * MIN }), NOW);
  eq([r.since, r.waitingMin], [NOW - 3 * MIN, 3], 'the idle reminder keeps the turn\'s end as the pane\'s time');
  const rm = B.buildTask(pane('rm', 'attention', menu, { afterEnd: true, statusSince: NOW - MIN, afterEndSince: NOW - 3 * MIN }), NOW);
  eq([rm.since, rm.waitingMin], [NOW - MIN, 1], 'a real menu after the turn ended counts from when it came');
  // Repeated heartbeats of the same attention change nothing, so the mark and its time stay.
  eq(B.nextStatus(s2, { state: 'attention' }), null, 'the same attention again: no change');
}

process.stdout.write('\nthe app passes the mark to the brain tab\n');
{
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert(/afterEnd: next\.afterEnd === true/.test(app) && /afterEndFrom: next\.afterEndFrom/.test(app), 'app.js stores afterEnd and where it came from with the pane\'s status');
  assert(/afterEnd: !!\(s && s\.afterEnd\)/.test(app) && /afterEndFrom: s && s\.afterEndFrom/.test(app), 'and brainInput hands them to buildTask');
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
