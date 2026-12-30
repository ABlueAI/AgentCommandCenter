'use strict';
// Run: node app/brain-convo-place.test.js
// S81: the brain tab's conversation keeps Blue's place and his selected text when an entry arrives,
// follows the newest entry when he is at the end, and says how many are new below. Measured in a
// real renderer (brain-convo-place-harness.js); app.js's side is in renderer/brain-conversation.test.js.

const { spawnSync } = require('child_process');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label, got) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label} (got ${JSON.stringify(got)})\n`); failed++; }
}

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'brain-convo-place-harness.js')];
if (process.platform === 'linux') args.unshift('--no-sandbox'); // containers run Electron as root
const run = spawnSync(require('electron'), args, { cwd: __dirname, env, encoding: 'utf8', timeout: 90000 });
let report = null;
try { report = JSON.parse(String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'))); } catch { report = null; }
if (!report || !report.ok) {
  process.stderr.write(`the harness did not report (${run.error ? `${run.error.message}, ` : ''}exit ${run.status}, signal ${run.signal}): ${report ? report.error : String(run.stderr || '').slice(-2000)}\n`);
  process.exit(1);
}
const r = report.result;
const END = 24; // brain-conversation.js END_SLACK
const near = (a, b) => Math.abs(a - b) <= 1;

assert(r.first.scrolls, 'the test conversation is longer than its column', r.first);
assert(r.first.gap <= 1 && !r.first.more.shown, 'drawn while the tab was hidden, it opens on the newest entry', r.first);
assert(r.follow.gap <= 1 && !r.follow.more.shown, 'at the end, a new entry is followed', r.follow);
assert(near(r.reading.beforeTop, r.reading.afterTop), 'scrolled up, the entry Blue reads stays where it is when three arrive', r.reading);
assert(r.reading.selectionKept, 'and the text he selected stays selected', r.reading);
assert(r.reading.more.shown && r.reading.more.inView && r.reading.more.text === '3 new below', 'a button in view says "3 new below"', r.reading);
assert(r.trimmed.gone && near(r.trimmed.afterTop, r.reading.beforeTop), 'when older entries fall off the top, his entry still stays where it is', r.trimmed);
assert(r.trimmed.more.text === '4 new below', 'and the count goes on', r.trimmed);
assert(r.trimmed.order.every((n, i, a) => i === 0 || n > a[i - 1]), 'the entries stay in order', r.trimmed);
assert(near(r.nextDay.afterTop, r.reading.beforeTop) && r.nextDay.selectionKept, 'at midnight his entry and his selected text stay', r.nextDay);
assert(r.nextDay.time !== r.nextDay.wasTime && r.nextDay.time.endsWith(r.nextDay.wasTime) && r.nextDay.more.text === '4 new below', 'and its time names the day now', r.nextDay);
assert(r.unreadable.map((m) => m.text).join() === '5 new below,5 new below', 'a "couldn\'t be read" line below counts as new, once while it is unseen', r.unreadable);
assert(near(r.hidden.afterTop, r.reading.beforeTop) && r.hidden.more.shown, 'leaving the tab and coming back keeps his place', r.hidden);
assert(r.clicked.gap <= 1 && !r.clicked.more.shown && r.clicked.focusInside, 'the button goes to the newest entry, hides, and leaves the keyboard on the column', r.clicked);
assert(r.followAgain.gap <= 1 && !r.followAgain.more.shown, 'and new entries are followed again', r.followAgain);
assert(r.scrolledBack.up.text === '1 new below' && r.scrolledBack.up.shown && !r.scrolledBack.down.shown, 'scrolling down himself hides the button too', r.scrolledBack);
assert(r.own.gap <= 1 && !r.own.more.shown, 'his own new message goes to the end', r.own);
assert(r.lower.gap <= END, 'a column made lower while following stays on the newest entry', r.lower);
assert(r.refused.text === 'refused', 'a refusal replaces the whole column', r.refused);
assert(r.back.gap <= 1 && r.back.entries > 20 && !r.back.more.shown, 'the next good read draws it again, at the end', r.back);

const [one, two, open, joined, nextDay, trimmed] = [r.finishedOne, r.finishedTwo, r.finishedOpen, r.finishedJoined, r.finishedNextDay, r.finishedTrimmed];
assert(one.lines === 0 && one.cards === 1, 'one finished task shows its card', one);
assert(two.lines === 1 && /^2 finished: pane-\d+, pane-\d+$/.test(two.text) && two.cardsSeen === 0 && two.timeSeen, 'two finished tasks show as one line with its time, their cards folded away', two);
assert(open.cardsSeen === 2, 'a click on the line shows both cards', open);
assert(joined.lines === 1 && /^3 finished: /.test(joined.text) && joined.cardsSeen === 3 && joined.last, 'a third joins the same line, still open, at the newest place', joined);
assert(joined.sameLine && joined.selectionKept && joined.focusKept, 'and his selected text and the keyboard stay in it', joined);
assert(nextDay.days && nextDay.selectionKept && nextDay.sameLine, 'at midnight the times inside it name their day', nextDay);
assert(trimmed.sameLine && /^2 finished: /.test(trimmed.text) && trimmed.cardsSeen === 2, 'an old task that leaves the log leaves the line, which stays open', trimmed);

process.stdout.write(`\nbrain-convo-place: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
