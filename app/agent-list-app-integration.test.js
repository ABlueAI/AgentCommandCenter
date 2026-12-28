'use strict';
// Run: node app/agent-list-app-integration.test.js
//
// S73's layout gate, MEASURED in a REAL Electron renderer running the real index.html, preload.js,
// app.js, agent-list.js, agent-dom.js and styles.css (agent-list-app-harness.js; only main is
// stubbed). Blue's rule is "not more than 8 visible": with more than 8 live agents, the sidebar's
// live box shows exactly 8 whole rows at rest (top), whatever the mix of status headings, cuts no
// row or heading at its edge, and scrolls for the rest; with 8 or fewer it does not scroll and cuts
// nothing. The collapsed groups sit below the box. The main grid never has more than 8 cards in
// view. A re-render keeps the box's scroll position. Nothing is fetched from the network.
//
// Where it runs: Windows CI (a desktop is always there). A Linux machine with no display (no
// DISPLAY or WAYLAND_DISPLAY) cannot open an Electron window, so this suite says SKIPPED there in
// its output and exits 0; run it under `xvfb-run -a node agent-list-app-integration.test.js`.

const { spawnSync } = require('child_process');
const path = require('path');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('agent-list-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

let electronPath = null;
try { electronPath = require('electron'); } catch { electronPath = null; }
assert(typeof electronPath === 'string' && electronPath.length > 0, 'the existing Electron dependency provides the executable');

const childEnv = Object.assign({}, process.env);
delete childEnv.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'agent-list-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(electronPath, args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 240000 });

let report = null;
const line = String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'));
try { report = JSON.parse(line); } catch { report = null; }
assert(report !== null, 'the harness produced a JSON report');
if (!report) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal}\nstderr tail:\n${String(run.stderr || '').split('\n').slice(-25).join('\n')}\n`);
  process.stdout.write(`\nagent-list-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(1);
}
assert(report.ok === true, `every scenario ran (fatal: ${JSON.stringify(report.fatal)})`);
const S = report.scenarios || {};
const MAX = 8;

for (const [name, total, open] of [['mixed11', 11], ['needsFirst11', 11], ['idle20', 20], ['exactly8', 8], ['five', 5], ['mixed11Open', 11, true], ['fiveOpen', 5, true]]) {
  // Each scenario also has 4 grouped worktrees: 1 automatic, 2 other apps (Codex, Claude), 1 finished.
  const grouped = open ? 4 : 0;
  const s = S[name] || {};
  const top = s.top || {};
  const box = top.box || {};
  const st = s.statuses || {};
  process.stdout.write(`\n${name}: ${total} live (${st.needs} needs you, ${st.working} working, ${st.idle} idle), ${top.headings} headings\n`);
  eq(top.rows, total, 'every live agent has a row in the live box');
  eq(top.rowH, 32, 'a row is 32 px tall, the height the cap is computed from');
  eq(top.fully, Math.min(total, MAX), `${Math.min(total, MAX)} rows lie fully inside the box's visible rectangle`);
  eq(top.cut, 0, 'no row is cut by the box\'s edge');
  eq(top.headsCut, 0, 'no status heading is cut by the box\'s edge');
  if (total > MAX) assert(box.scrollHeight > box.clientHeight, `the box scrolls for the rest (scrollHeight ${box.scrollHeight} > clientHeight ${box.clientHeight})`);
  else eq(box.scrollHeight, box.clientHeight, 'the box does not scroll');
  eq(box.overflowY, 'auto', 'the box scrolls inside itself');
  assert(s.lastRowReachable === true, 'scrolled to the end, the last row is fully in view');
  const b = s.bottom || {};
  assert(b.fully >= Math.min(total, MAX) && b.fully + b.cut <= MAX + 1, `scrolled to the end: ${b.fully} whole rows, ${b.cut} cut (a heading above scrolled out leaves room for part of one more row)`);
  assert(s.scrollKeptAfterRender === true, 'a re-render keeps the box where it was scrolled');
  const groups = top.groups || [];
  eq(groups.map((g) => g.group), ['automatic', 'other', 'finished'], 'the three groups are listed');
  if (open) assert(groups.every((g) => g.expanded === 'true'), 'the groups are open, as saved');
  else assert(groups.every((g) => g.expanded === 'false'), 'the groups are closed by default');
  assert(groups.length === 3 && groups.every((g) => g.belowBox && g.height > 0), 'the collapsed groups sit below the live box, with height');
  // The grid's own cap is 8 cards (2 or 4 columns); a short window can show fewer, never more.
  const grid = top.grid || {};
  eq(grid.shown, true, 'the Agents view shows the grid');
  eq(grid.cards, total + grouped, open ? 'the grid has a card per live agent and per grouped worktree' : 'the grid has one card per live agent');
  eq(grid.groupCards, grouped, open ? 'the open groups\' worktrees have cards' : 'closed groups have no cards');
  eq(grid.headings, open ? 5 : 0, open ? 'three group headings plus Codex and Claude' : 'no group headings');
  assert(grid.liveFirst === true, 'live cards come first');
  // S47 x S73: every card carries its branch-status line, and the fixed card height leaves room for
  // it and the path line above it (neither squeezed, nothing past the card's bottom edge).
  eq(grid.withStatusLine, grid.cards, 'every card has its branch-status line');
  eq(grid.squeezed, 0, `no line on any card is squeezed by the card height (content short by ${grid.shortBy}px; line heights ${JSON.stringify(grid.rowHeights)})`);
  eq(grid.overflowing, 0, 'no line on any card runs past the card\'s bottom');
  assert(grid.fully + grid.cut <= MAX, `the grid has at most ${MAX} cards in view (${grid.fully} whole, ${grid.cut} cut)`);
  const cardCount = total + grouped;
  if (cardCount > MAX) assert(grid.scrolls === true, 'the grid scrolls for the rest');
  // A window shorter than the cap (a small CI screen) clips the grid and it scrolls; that is fine.
  else if (grid.clientHeight >= grid.capPx - 0.5) eq(grid.scrolls, false, 'the grid does not scroll');
  else process.stdout.write(`  (the window is shorter than the grid's cap, ${grid.clientHeight} < ${grid.capPx} px: not checked for no scrolling)\n`);
  // With a group open its headings take room, so fewer whole cards may fit; never more than 8.
  if (!open && grid.clientHeight >= grid.capPx - 0.5) eq(grid.fully, Math.min(total, MAX), `with room for its cap, ${Math.min(total, MAX)} cards are fully in view (${grid.columns} columns)`);
}

process.stdout.write('\nS100 (b): a click on an agent opens its pane (real clicks)\n');
{
  const c = S.clicks || { agents: [] };
  const [one, two] = c.agents;
  const front = (r, folder) => !!r && r.seen.view === 'terminals' && r.seen.active === folder && r.seen.shown.includes(folder);
  assert(c.engine === true, 'the page runs its normal layout engine');
  assert(front(c.closed, one) && c.closed.starts.length === 1 && c.closed.starts[0].cwd === one && c.closed.starts[0].cli === 'claude', 'an agent with no pane: one pane opens, its own CLI in its own folder');
  assert(front(c.otherTab, one) && c.otherTab.starts === 0, 'a pane behind another tab, from the Agents view: brought to the front, nothing started');
  assert(!!c.enlarged && c.enlarged.active === two && !c.enlarged.shown.includes(one), 'with another pane enlarged, it is hidden');
  assert(front(c.behindEnlarged, one) && c.behindEnlarged.starts === 0, 'and a click brings it back to the front');
  assert(front(c.ended, one) && c.ended.starts === 0 && c.ended.state === 'exited', 'an agent that ended: its last screen is shown, nothing started');
  assert(front(c.reopened, one) && c.reopened.starts.length === 1, 'its pane closed: a double click opens exactly one');
  assert(!!c.notMakos && c.notMakos.starts === 0 && c.notMakos.seen.view === 'agents' && c.notMakos.focused === 'automatic', 'a routine\'s folder: its card is shown and nothing starts');
  assert(front(c.keyboard, two) && c.keyboard.starts === 0, 'Enter on an agent\'s name does the same as a click');
}

process.stdout.write('\nnothing reached the network, and no renderer errors\n');
eq(report.remote, [], 'no remote request');
eq(report.consoleErrors, [], 'no console errors');

process.stdout.write(`\nagent-list-app-integration: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
