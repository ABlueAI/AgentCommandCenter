'use strict';
// Run: node app/pane-links-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S74: a link clicked in a terminal pane of the running app (e2e/pane-links.js) asks once, shows the whole
// address, and opens exactly that, or nothing. The planted run, with the pane's link handlers taken away,
// must open nothing, or the check would prove nothing.
//
// Not covered: how the question box looks, the browser itself, a link drawn by Codex or Gemini.

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, SHORT, LONG, NAMED, PR, JOB, REFUSED } = require('./e2e/pane-links.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('pane-links-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const facts = (r) => (r ? JSON.stringify(r) : 'it did not run');
// One question, showing the address, with Cancel as the safe answer; then that address, once.
const opens = (r, url) => !!r && r.asked.length === 1 && r.asked[0].detail === url && r.asked[0].safe === true && r.opened.length === 1 && r.opened[0] === url;
const silent = (r) => !!r && r.asked.length === 0 && r.opened.length === 0;

async function main() {
  const S = {};
  const result = await runScenario(scenario(S), { artifactsDir: null, keep: false });
  assert(!result.error && !result.skipped && result.checks.length > 0 && result.checks.every((x) => x.ok), `the running app did every step (${result.error || result.checks.filter((x) => !x.ok).map((x) => `${x.label}: ${x.detail}`).join('; ') || 'no fault'})`);

  const p = S.plain || {}, a = S.agent || {}, b = S.planted || {};
  assert(opens(p.short, SHORT), `plain: a link in brackets opens without the bracket and the full stop (${facts(p.short)})`);
  assert(p.cols < LONG.length, `plain: the long link is wider than the pane (${p.cols} columns)`);
  assert(opens(p.longFirst, LONG), `plain: a link that runs on over more rows opens whole from its first row (${facts(p.longFirst)})`);
  assert(opens(p.longLast, LONG), `plain: and from its last row (${facts(p.longLast)})`);
  assert(opens(p.named, NAMED), `plain: a link behind a name shows and opens its real address (${facts(p.named)})`);
  assert(silent(p.nothing), `plain: a click on other words asks nothing (${facts(p.nothing)})`);
  assert(!!p.cancelled && p.cancelled.asked.length === 1 && p.cancelled.opened.length === 0, `plain: Cancel opens nothing (${facts(p.cancelled)})`);
  assert(!!p.dragged && p.dragged.selected.length >= 10 && SHORT.includes(p.dragged.selected) && silent(p.dragged), `plain: selecting part of a link selects it and asks nothing (${facts(p.dragged)})`);
  assert(silent(p.copied) && !!p.dragged && p.copied.clipboard === p.dragged.selected, `plain: a right-click on that selection copies it and asks nothing (${facts(p.copied)})`);
  assert(silent(p.pasted), `plain: a right-click on a link with nothing selected asks nothing (${facts(p.pasted)})`);
  assert(silent(p.little) && p.little.selected.length > 0, `plain: nor does selecting a letter or two (${facts(p.little)})`);
  assert(silent(p.down) && p.down.selected.length > 100, `plain: nor a drag straight down over a link of more rows (${facts(p.down)})`);
  assert(opens(p.slipped, SHORT), `plain: a click in which the mouse slips a little still opens it (${facts(p.slipped)})`);
  assert(opens(p.twice, SHORT), `plain: a double click asks once (${facts(p.twice)})`);
  for (const [name, [, , reason]] of Object.entries(REFUSED)) {
    const r = p.refused && p.refused[name];
    assert(silent(r) && r.logs.length > 0 && r.logs.every((l) => l.includes(reason)), `plain: ${name} is refused without a question, and Logs says why (${facts(r)})`);
  }
  assert(opens(a.whole, PR), `agent: a link on one row opens (${facts(a.whole)})`);
  assert(opens(a.first, JOB), `agent: the first half of a link Claude Code broke over two rows opens the whole address (${facts(a.first)})`);
  assert(opens(a.second, JOB), `agent: and so does its second half (${facts(a.second)})`);
  assert(opens(a.nested, PR), `agent: the second half of a link in brackets too (${facts(a.nested)})`);
  assert(silent(a.words), `agent: a click on other words asks nothing (${facts(a.words)})`);
  assert(!!a.dragged && a.dragged.selected.length >= 10 && silent(a.dragged), `agent: Shift and a drag over a link selects it and asks nothing (${facts(a.dragged)})`);
  assert(opens(a.after, JOB), `agent: a click on the link right after that opens it (${facts(a.after)})`);
  assert(silent(a.handed), `agent: a drag without Shift asks nothing (${facts(a.handed)})`);
  assert(silent(b.short) && silent(b.named), `planted: with the pane's link handlers taken away nothing opens, and that is caught (${facts(b)})`);
  if (failed) for (const [name, r] of Object.entries(S)) if (r && r.text) process.stderr.write(`${name}, ${r.cols} columns:\n${r.text.map((l) => `    | ${l}`).join('\n')}\n`);

  process.stdout.write(`\npane-links-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`pane-links-app-integration crashed: ${(e && e.stack) || e}\n`); process.exit(1); });
