'use strict';
// Run: node app/brain-app-integration.test.js
//
// S18's end-to-end gate (docs/DESIGN-BRIEF-1.1.md section 9, "S18"), measured in a REAL Electron
// renderer running the real index.html, preload.js, app.js, shell-nav.js, in-focus-card.js and
// brain-stage.js (brain-app-harness.js; only main is stubbed). It checks: nodes appear for live
// panes and sit higher when more urgent; a permission prompt always shows as a red card; a card
// answer reaches the pane (counted at the `pty-write` IPC boundary) as the menu's digit or Esc, and
// the permission card has no Allow once;
// a click on a node opens the In-focus card in its state; Ctrl+F (a real key event) opens find,
// which finds a node by content; more than 8 tasks group by repo and a click fans them out; with the
// group folded again, a real Ctrl+F and a typed query open it, and Enter focuses the match (S81); Open
// pane goes to the control room; the shark draws, stops on another tab and pauses with the view,
// and under reduced motion a window resize redraws its still frame;
// and nothing is fetched from the network.
//
// The shark runs on software WebGL here (SwiftShader, harness only). Its state timing, reduced
// motion and the 30 fps rule are unit-tested in renderer/shark-shape.test.js; the 30 fps frame
// time full screen is for S18's PC-check session (docs/PLAN-1.1.md); a real Claude Code permission
// prompt, recorded, is in renderer/recorded-prompt.test.js and e2e/brain-card-answer.js. S82: the shark opens "What Mako knows" on Blue's real click (not a click
// from code) with every section from a fixture vault; search finds a planted note; a line opens as
// Obsidian's open-by-path; "new topic" by phrase writes the note and the index; the control room
// shows the Topics list and the dispatch log; a missing vault is named with its path and reason.

const { spawnSync } = require('child_process');
const path = require('path');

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
const args = [path.join(__dirname, 'brain-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(electronPath, args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 240000 });

let report = null;
const line = String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'));
try { report = JSON.parse(line); } catch { report = null; }
assert(report !== null, 'the harness produced a JSON report');
if (!report) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal}\nstderr tail:\n${String(run.stderr || '').split('\n').slice(-25).join('\n')}\n`);
  process.stdout.write(`\nbrain-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(1);
}
assert(report.ok === true, `every scenario ran (fatal: ${JSON.stringify(report.fatal)})`);
const S = (report.scenarios || {}).stage || {};

process.stdout.write('\nthe stage: nodes from live panes, more urgent higher\n');
assert(S.mounted === true, 'stage, conversation and right panel are mounted in the brain frame');
assert(/No live tasks/.test(S.emptyText || ''), 'with no panes the stage says so');
process.stdout.write('\nS81: the drawn conversation from the event log\n');
// S80 part 2c (d): a worker's question, on the real ask broker, answered by real mouse and typing.
const Q = (report.scenarios && report.scenarios.questions) || {};
eq(Q.quiet, '', 'no worker question: nothing is drawn');
assert(Q.shown === true && /login-page \(a worker\) asks:Which store\? <img src=x/.test(Q.text || ''), "a worker's question shows as a card, as text only");
eq(Q.xss, false, 'no script ran from the question');
eq(Q.afterCodeClick, 1, 'a click from code answers nothing');
eq([Q.first && Q.first.answered, Q.first && Q.first.answer], [true, 'Port'], 'his real click reaches the waiting worker');
eq(Q.gone, true, 'and the card leaves');
eq([Q.typed, Q.focused], ['Save now', true], 'a refresh keeps his typing and the cursor');
eq([Q.second && Q.second.answered, Q.second && Q.second.answer], [true, 'Save now'], 'a typed answer reaches the worker');
const convo = S.convo || [];
eq(convo.map((c) => c.entry), ['message', 'message', 'receipt', 'unreadable'], 'the log draws as two messages, a receipt mark and the unreadable count');
assert(convo[0] && convo[0].from === 'blue' && /Fix the login page/.test(convo[0].text), "Blue's message is drawn as his");
assert(convo[1] && convo[1].from === 'composer' && /<img src=x/.test(convo[1].text), "the Composer's reply is drawn as text, markup and all");
eq(S.convoImgs, 0, 'no element is made from a record\'s text');
eq(S.convoXss, false, 'no script ran from a record\'s text');
assert(convo[2] && /pane-a: no receipt/.test(convo[2].text), 'a missing receipt is shown');
assert(convo[3] && /1 log record couldn't be read/.test(convo[3].text), 'a line the reader could not parse is counted, never dropped');
assert(/^The shark is ready/.test(S.sharkNote || ''), `the shark's shape file loads in the real app (got ${JSON.stringify(S.sharkNote)})`);
eq((S.paneIds || []).length, 3, 'three panes started');
const nodes = S.nodes || [];
eq(nodes.length, 3, 'one node per live pane');
const y = (id) => (nodes.find((n) => n.id === id) || {}).y;
const [p1, p2, p3] = S.paneIds || [];
assert(y(p1) === y(p2) && y(p1) < y(p3), 'the two waiting panes share the top row, above the working one');
eq(nodes.map((n) => n.state), ['needs', 'needs', 'working'], 'node states come from pane status');
eq(S.counts, 'Waiting on you 2 · On agents 1 · Ready 0', 'the counts line');
eq((S.lines || []).map((l) => l.state).sort(), ['needs', 'needs', 'working'], 'a line from the shark to each node');
assert((S.lines || []).every((l) => (l.state === 'needs') === (l.dash !== 'none')), 'dashed only where the task waits on Blue');

process.stdout.write('\ncards: a permission prompt is always red; answers reach the pane\n');
const cards = S.cards || [];
const perm = cards.find((c) => c.kind === 'permission');
assert(perm && /mk-card-permission/.test(perm.cls), 'the permission prompt shows as a permission card');
eq(S.permissionBorder, 'rgb(242, 96, 107)', 'its border is the needs-you red');
eq(S.needsToken, '#f2606b', 'which is the status-needs token');
assert(perm && /Mako never answers this for you/.test(perm.text), 'with "Mako never answers this for you"');
assert(cards.some((c) => c.kind === 'question' && /Which store/.test(c.text)), 'the question shows as a question card');
eq(S.allowOnceButtons, 0, 'the permission card has no Allow once: approving happens in the pane');
eq(S.syntheticDenyWrites, [], 'S81: a synthetic Deny click (code in the page) sends nothing to the pane');
assert(/^Not sent: not-blue/.test(S.syntheticDenyNotice || ''), `and says why (got ${JSON.stringify(S.syntheticDenyNotice)})`);
eq(S.syntheticQuestionWrites, [], '#716: a synthetic answer click on a question card sends nothing to the pane');
assert(/^Not sent: not-blue/.test(S.syntheticQuestionNotice || ''), `and says why (got ${JSON.stringify(S.syntheticQuestionNotice)})`);
eq(S.writes, [{ id: p1, data: '\u001b' }, { id: p2, data: '2' }], 'Deny reached its pane as Esc and an answer as its digit, at the IPC boundary');
eq(S.duplicateWrites, [], 'a second Deny on the same prompt sends nothing');
eq(S.newPermissionShown, true, 'when the pane asks again, the new card shows the new command');
eq(S.oldCommandOnNewCard, false, 'and not the answered request above it on the screen (read from where the pane last started working)');
eq(S.focusState, 'permission', 'a click on a node opens the In-focus card in its state');
eq(S.syntheticFocusDenyWrites, [], 'S81: a synthetic Deny on the In-focus card sends nothing');
eq(S.denyWrites, [{ id: p1, data: '\u001b' }], 'Deny on the In-focus card reached the pane as Esc');
assert(S.rightNow === true, 'Back to Right now shows the counts');
// S18: the finished card's Open PR, by real clicks in the running app.
eq(S.verdictShell, null, 'S18: a finished + Shell pane has no line about a PR');
assert(/^PR not known\. /.test(S.verdictUnlisted || ''), `S18: folders git could not list: the PR is not known, never "no PR" (got ${JSON.stringify(S.verdictUnlisted)})`);
assert(/^NOT READY: PR #77 is still a draft/.test(S.verdictDraft || ''), `S18: a finished agent's card says its PR is a draft (got ${JSON.stringify(S.verdictDraft)})`);
assert(/^PR #77 is marked ready on GitHub.* Its TLDR says whether it is READY TO MERGE\.$/.test(S.verdictReady || ''), `S18: and once it is marked ready, where the verdict is read (got ${JSON.stringify(S.verdictReady)})`);
assert(/^PR not known\. /.test(S.verdictFailedRefresh || ''), `S18: after a failed agent refresh the old lists are not trusted (got ${JSON.stringify(S.verdictFailedRefresh)})`);
eq(S.openPrDisabled, false, 'S18: a finished pane\'s In-focus card has Open PR, wired');
assert(/^Not opened: main-folder\. /.test(S.openPrShellNotice || ''), `S18: Open PR on a + Shell pane says it runs in the project's own folder (got ${JSON.stringify(S.openPrShellNotice)})`);
assert(/^Not opened: worktrees-not-listed\. Git could not list/.test(S.openPrUnlistedNotice || '') && Array.isArray(S.openPrUnlistedOpened) && S.openPrUnlistedOpened.length === 0, `S18: when git listed no folders, Open PR says git failed and opens nothing, never "pick its project" (got ${JSON.stringify(S.openPrUnlistedNotice)})`);
eq(S.openPrShellOpened, [], 'S18: and opens nothing');
eq(S.openPrOpened, ['https://github.com/ABlueAI/AgentCommandCenter/pull/77'], 'S18: on an agent\'s worktree, Blue\'s click opens the PR on its branch through open-external');
assert(/^Opening PR #77 for .+ in your browser\.$/.test(S.openPrNotice || ''), 'S18: and the find line names the PR, in words');
assert(/^Not opened: open-failed\./.test(S.openPrRefusedNotice || ''), `S18: when open-external refuses, the find line says the browser was not opened (got ${JSON.stringify(S.openPrRefusedNotice)})`);
assert((S.openPrRefusedLog || []).some((l) => /url-not-allowed/.test(l)), 'S18: and Logs has open-external\'s reason');

process.stdout.write('\nCtrl+F, grouping and Open pane\n');
eq(S.findFocused, 'makoStageFind', 'a real Ctrl+F on the brain tab focuses find');
assert(/^1 found/.test((S.findByContent || {}).status || ''), 'find matches by content (the question on screen)');
eq(S.findNone, 'No task matches.', 'no match says so');
eq((S.groups || []).length, 1, 'nine tasks in one repo: one group node');
assert(/· 9/.test(((S.groups || [])[0] || {}).text || ''), 'the group shows its count');
eq(S.nodesWhenGrouped, 0, 'no single nodes while grouped');
{
  assert(/^Repo unknown/.test(((S.groups || [])[0] || {}).key || ''), 'S18: the group is the one of panes whose repo is unknown');
  eq(S.unknownRepoEmblems, 0, 'S18: panes whose repo is not known yet get no emblem');
  const e = S.groupEmblem || {};
  assert(typeof e.letter === 'string' && e.letter === e.railLetter && e.letter.length === 1, `S18: the folded repo carries the rail's letter (got ${JSON.stringify(e)})`);
  assert(e.sameColour === true && !/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(e.colour), 'S18: in the rail\'s colour');
  assert(Array.isArray(e.name) && e.name[0] > 0 && e.name[0] >= e.name[1], `S18: the repo's name and count are whole beside it (width, needed: ${JSON.stringify(e.name)})`);
  assert(e.inside === true && e.clear === true && JSON.stringify(e.size) === '[26,26]', `S18: a round emblem inside the node, clear of the state dot and the words (got ${JSON.stringify(e)})`);
}
{
  const r = S.emblemRow || {};
  eq((r.wide || []).map((n) => n.letter + n.shown + n.name).sort(), ['Rtruetrue', 'Rtruetrue', 'Rtruetrue', 'Rtruetrue'], 'S18: four folded repos at once, each with its emblem and its whole name');
  assert(new Set((r.wide || []).map((n) => n.colour)).size > 1, `S18: repos with the same letter differ by colour (got ${JSON.stringify((r.wide || []).map((n) => n.colour))})`);
  assert((r.narrow || []).length === 4 && r.narrow.some((n) => !n.shown) && r.narrow.every((n) => n.right <= 300), `S18: on a stage too narrow for them the emblem goes and the nodes stay inside (got ${JSON.stringify(r.narrow)})`);
  eq(r.none, { groups: ['No repo'], emblems: 0 }, 'S18: panes with no repo get no emblem in the real app');
  assert((r.again || []).length === 4 && r.again.every((n) => n.shown), 'S18: and with room it is back');
  const long = r.long || [];
  assert(long.length === 8 && long.every((n) => n.name) && long.filter((n) => !n.shown).length >= 4 && long.some((n) => n.shown), `S18: in a crowded row the emblem goes before a repo's name or count is cut (got ${JSON.stringify(long)})`);
}
eq(S.nodesFanned, 9, 'a click on the group fans its tasks out');
eq(S.zoomFolded, { groups: 1, nodes: 0 }, 'S81: the grouping select folds the group back');
assert(typeof S.zoomExpectedId === 'string' && S.zoomExpectedId.length > 0, 'S81: the folded group holds the task whose question mentions history');
eq(S.zoomFindFocused, 'makoStageFind', 'S81: a real Ctrl+F with the group folded focuses find');
eq(S.zoomFound && S.zoomFound.query, 'history', 'S81: the query arrives as real key events');
eq(S.zoomFound && S.zoomFound.focusedTask, S.zoomExpectedId, 'S81: Enter puts keyboard focus on the matching task found inside the folded group (Ctrl F finds a node after zoom)');
eq(S.zoomFound && S.zoomFound.hit, true, 'S81: that node is marked as a find hit');
eq(S.zoomTyped, { active: 'makoStageFind', groups: 0, nodes: 9 }, 'S81: typing opens the folded group that holds the match, and focus stays in find');
eq(S.zoomFound && [S.zoomFound.groups, S.zoomFound.nodes], [0, 9], 'S81: after Enter the group stays open');
assert(/^1 found; showing /.test((S.zoomFound || {}).status || ''), `S81: the find line names the match (${JSON.stringify((S.zoomFound || {}).status)})`);
eq(S.agedOut, { id: S.agedOutExpectedId, state: 'needs', stalled: true, word: 'Stalled' }, 'a working pane whose status aged into a stale unknown still turns Stalled after 20 silent minutes');
eq(S.usageStop, { stalled: false, needsYou: false, waiting: true }, 'the same pane in a usage stop (a full 5-hour window) shows Waiting for reset, not Stalled, through brainInput');
eq(S.triesBefore, { stalled: false, word: 'Failed' }, 'issue #463: after 4 failed tries the pane shows Failed, not Stalled');
assert(S.triedOut && S.triedOut.stalled === true && S.triedOut.word === 'Stalled' && S.triedOut.state === 'needs', `issue #463: the fifth failed try in a row turns the pane Stalled through the real stall watch (got ${JSON.stringify(S.triedOut)})`);
assert(S.triedOut && S.triedOut.silentMs < 60000, 'issue #463: it was still printing output, so the 20-minute silence did not do it');
eq(S.triesCleared, { stalled: false }, 'issue #463: a turn that ends normally clears the count, so working again is not Stalled');
// Queue item 5: a heartbeat that repeats a pane's status redraws nothing; a change while the brain
// tab is hidden marks it out of date and redraws once when it is shown; a burst joins into one.
assert(S.repeatHeartbeats && S.repeatHeartbeats.n <= 1, `30 heartbeats repeating 3 panes' status, tab showing: no redraw from them (at most one, the 5-second timer's; main 60eff54 measured 30 redraws reading 240 screen rows) (got ${JSON.stringify(S.repeatHeartbeats)})`);
assert(S.hiddenChanges && S.hiddenChanges.n === 0 && S.hiddenChanges.stale === true, `heartbeats and a status change while the brain tab is hidden: no redraw, the stage marked out of date (got ${JSON.stringify(S.hiddenChanges)})`);
assert(S.shownAgain && S.shownAgain.n >= 1 && S.shownAgain.n <= 2 && S.shownAgain.state === 'turn ended' && S.shownAgain.stale === false, `showing the tab again redraws it with the change made while hidden (got ${JSON.stringify(S.shownAgain)})`);
assert(S.burst && S.burst.n >= 1 && S.burst.n <= 2 && S.burst.states.every((x) => x === 'working'), `three status changes sent together join into one or two redraws and all show (got ${JSON.stringify(S.burst)})`);
assert(S.windowHidden && S.windowHidden.n === 0 && S.windowHidden.stale === true, `a change while the window is hidden: no redraw, the stage marked out of date (got ${JSON.stringify(S.windowHidden)})`);
assert(S.windowShown && S.windowShown.n === 1 && S.windowShown.state === 'turn ended' && S.windowShown.stale === false, `the window shown again redraws the stage once, with that change (got ${JSON.stringify(S.windowShown)})`);
assert(typeof S.hiddenPaneLabel === 'string' && S.hiddenPaneLabel.length > 0 && (S.finishedLine || '').includes(S.hiddenPaneLabel), `a pane opened and closed while the brain tab is hidden is in its finished line (got ${JSON.stringify({ label: S.hiddenPaneLabel, line: S.finishedLine })})`);
eq(S.afterOpenTab, 'control', 'Open pane goes to the control room');
eq([S.viewBeforeOpen, S.viewAfterOpen], ['logs', 'terminals'], 'and to its Terminals view, even when the control room was left on Logs');

process.stdout.write('\nthe shark: draws on the brain tab, stops when hidden, pauses with the view\n');
assert(S.sharkStarted === true, `the real Three.js renderer started (note: ${JSON.stringify(S.sharkNoteAfter)})`);
eq(S.directDraw, 'ok', 'the real renderer draws a frame (thinking state) without an error');
assert(S.sharkCanvas && S.sharkCanvas.w > 0 && S.sharkCanvas.h > 0, 'into a canvas on the stage');
const windowLive = S.docHidden === false;
if (windowLive && S.reducedMotion === true) {
  // This machine asks for less motion (Windows CI runners do): the shark draws one still frame
  // and its clock stops (brief 3.6, "it holds still and keeps its glow").
  process.stdout.write('  (this machine asks for reduced motion: checking the still frame)\n');
  assert(S.framesAtStart >= 1, `reduced motion: a still frame was drawn (${S.framesAtStart})`);
  eq(S.sharkFramesPerSecond, 0, 'reduced motion: no further frames while nothing changes');
  eq(S.sharkRunningShown, false, 'reduced motion: the clock stays stopped');
} else if (windowLive) {
  assert(S.sharkFramesPerSecond > 0 && S.sharkFramesPerSecond <= 31, `the clock draws, at no more than 30 fps by default (${S.sharkFramesPerSecond} frames in 1 s)`);
  eq(S.sharkRunningShown, true, 'back on the brain tab it runs again');
} else {
  // This runner reports the window hidden (Windows CI can), so the clock rightly draws nothing and
  // its draw rate can't be observed here; its rules are unit-tested in shark-shape.test.js.
  process.stdout.write(`  (window hidden on this runner, animation frames in 0.5 s=${S.rafTicks}; the clock draw rate is not checked here)\n`);
  eq(S.sharkFramesPerSecond, 0, 'with the window hidden the clock draws nothing (hidden means stopped)');
}
eq(S.sharkFramesHidden, 0, 'on another tab it draws nothing');
eq(S.sharkRunningHidden, false, 'and its clock is stopped');
// Issue #906, with motion forced on (emulated) so the clock is running when main says "away".
eq(S.awayMotionOn, true, 'issue #906: motion forced on (emulated) for the minimize check');
if (windowLive) eq(S.sharkRunningBeforeAway, true, 'issue #906: with motion on, the clock runs before the minimize');
eq(S.sharkFramesAway, 0, 'issue #906: with main saying the window is minimized, it draws nothing');
eq(S.sharkRunningAway, false, 'issue #906: and its clock is stopped');
if (windowLive) {
  eq(S.sharkRunningBack, true, 'issue #906: restored, it runs again');
  assert(S.sharkFramesBack >= 1, `issue #906: restored, it draws again (${S.sharkFramesBack} frames in 0.3 s)`);
}
eq(S.sharkPausedWithView, true, 'the stage\'s Pause freezes the shark too');
eq(S.stillReduced, true, 'reduced motion forced on (emulated) for the resize check');
if (windowLive) {
  // Codex's finding on d832b28: a resize clears the canvas, so it must wake the stopped clock.
  eq(S.stillRunningBefore, false, 'reduced motion: the clock has stopped after its still frame');
  assert(S.stillFramesAfterResize >= 1, `reduced motion: a window resize redraws the still shark (${S.stillFramesAfterResize} frames)`);
  assert(S.dragPoint !== null && S.dragPoint !== undefined, 'a free point of the stage reaches the shark\'s canvas (the lines, nodes and label leave it room)');
  assert(S.dragFrames >= 1, `reduced motion: a real drag on the brain tab draws a new still frame (${S.dragFrames} frames)`);
  assert(S.resetFrames >= 1, `a real double-click resets the view and draws it (${S.resetFrames} frames)`);
  if (report.shots && report.shots.length) process.stdout.write(`  pictures: ${report.shots.join('; ')}\n`);
  eq(S.stillRunningAfterResize, false, 'and the clock stops again after that one frame');
} else {
  process.stdout.write('  (window hidden on this runner: the still-frame redraw after a resize is not observable here)\n');
}

process.stdout.write('\nS82: "What Mako knows", Topics and the dispatch log\n');
{
  const K = (report.scenarios || {}).knows || {};
  eq(K.sharkTitle, 'What Mako knows', 'the shark is a live button titled "What Mako knows"');
  eq(K.hiddenAfterCodeClick, true, 'a click from code does not open the panel');
  eq(K.sections, ['brief', 'summary', 'decisions', 'sessions', 'unsure', 'topics', 'search'], "Blue's click opens it with every section");
  // S84: the real jobs ran over the fixture vault (GitHub a stand-in) and show in both panels.
  const D = K.dailyStatus || {};
  eq([D.ok, (D.jobs || []).map((j) => j.id)], [true, ['brief', 'summary']], 'S84: both jobs report a state');
  assert((D.jobs || []).every((j) => ['done', 'late'].includes(j.state)), `S84: each job wrote its latest note (${JSON.stringify(D.jobs)})`);
  assert(/Morning brief 07:30/.test(K.rightNowDaily || '') && /Evening summary 22:00/.test(K.rightNowDaily || ''), '"Right now" shows the brief\'s and the summary\'s states');
  assert(/Evening summary, \d{4}-\d{2}-\d{2}/.test(K.panelText || '') && (K.panelText || '').includes('#40 "Harness merged PR"'), '"What Mako knows" shows the evening summary with its merged PR');
  const text = K.panelText || '';
  assert(text.includes('First: the harness brief line'), "today's brief from the fixture vault");
  assert(/^\d{4}-\d{2}-\d{2}$/.test(K.decisionDate || '') && text.includes(`${K.decisionDate} · The harness decision line`),
    `a decision with its date (dated ${K.decisionDate}, today, so the real log's newer entries never push it off)`);
  assert(text.includes('Harness task note'), 'a session note');
  assert(text.includes('The harness unsure line'), '"What Mako is unsure of"');
  assert((K.links || []).includes('Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-08 A-1 Harness task.md'), 'lines link their real files');
  assert(/Notes\/Planted: the axolotl almanac/.test(K.searchText || ''), 'search finds the planted note');
  eq(K.opened, [`obsidian://open?path=${encodeURIComponent(K.plantedPath || '')}`], 'Open reaches main as Obsidian open-by-path for that file');
  eq([K.topicNote, K.topicIndex], [true, true], '"new topic" by phrase writes the topic note and the index');
  assert((K.dispatchRows || []).length === 1 && /Started video \/ lane-a in AgentCommandCenter/.test(K.dispatchRows[0]) && /claude opus-5\.5, high/.test(K.dispatchRows[0]) && /Why: Add captions to Video Scout/.test(K.dispatchRows[0]) && /Tier 2/.test(K.dispatchRows[0]) && /Now: working/.test(K.dispatchRows[0]), 'the dispatch log lists the start with its model, who and why');
  assert(/Harness topic · working/.test(K.controlTopics || ''), 'the control room lists the topic');
  assert(/Vault not readable\./.test(K.refusedText || '') && (K.refusedText || '').includes(`Folder: ${K.missingPath}`) && /Reason: ENOENT/.test(K.refusedText || ''), 'a missing vault: "Vault not readable" with its path and reason');
}

process.stdout.write('\nthe Activity list: changes made while Blue is on the control room\n');
{
  const A = (report.scenarios || {}).away || {};
  const got = A.entries || [];
  const sent = A.sent || [];
  assert(A.tabHidden === true, 'the brain tab was not on screen while the pane changed');
  eq(got.map((e) => e.word), ['New', 'Working', 'Needs you', 'Working'], 'a pane opened, asked and answered while the tab was hidden: every change is listed once');
  // Each line's time is its own change's (within half a second), not the time the tab was shown.
  assert(sent.length === 3 && sent.every((t, i) => got[i + 1] && Math.abs(got[i + 1].at - t) < 500), `each with the time it happened (got ${JSON.stringify(got.map((e) => e.at - (sent[0] || 0)))} against ${JSON.stringify(sent.map((t) => t - sent[0]))}, shown at ${(A.shownAt || 0) - (sent[0] || 0)})`);
  assert((A.lines || []).length === 4 && /: Working$/.test(A.lines[0]) && /: New$/.test(A.lines[3]), `and drawn newest first (got ${JSON.stringify(A.lines)})`);
}

process.stdout.write('\nnothing reached the network, and no renderer errors\n');
eq(report.remote, [], 'no remote request');
eq(report.consoleErrors, [], 'no console errors');

process.stdout.write('\nthe stage view: hide the shark (the saved view, a pick, a failed save)\n');
{
  const V = (report.scenarios || {}).sharkView || {};
  assert(V.started === true, 'the shark renderer started with uiSharkView saved');
  eq(V.pickerAtStart, 'stars', 'the brain tab opens the picker on the saved view');
  eq(V.showAtStart, { shark: false, glow: false, stars: true }, 'and the drawing starts with the shark and the glow hidden');
  eq(V.showAfterPick, { shark: false, glow: true, stars: true }, 'a pick reaches the drawing at once');
  eq(V.glowAtStart, { hot: '#40a8ff', deep: '#7a3cff', core: 0 }, 'the shark starts with the saved inner glow; 0% is core 0, the glow hidden');
  eq(V.glowSetRunning, true, 'a glow set on the Settings page is taken');
  eq(V.glowAfterSet, { hot: '#40a8ff', deep: '#7a3cff', core: 1.13 }, 'and reaches the running drawing at once (150% of Dusk\'s 0.75)');
  eq(V.glowStatusRunning, '', 'with no "next starts it" note, since the shark is running');
  eq(V.lookSetRunning, true, 'S81: a look picked on the Settings page is taken');
  eq(V.lookAfterSet, { name: 'Rosette', shell: '#4a2fc8', hot: '#ffd6a0', deep: '#ff4f7a', core: 0.9 }, 'and the running drawing switches to Rosette with Rosette\'s own glow at once');
  eq(V.lookStatusRunning, '', 'with no "next starts it" note');
  eq(V.lookGlowRunning, true, 'a glow change after it is taken');
  eq(V.lookGlowAfter, { name: 'Rosette', core: 0.45 }, 'and keeps the look: 50% of Rosette\'s 0.9');
  eq(V.savesAfterPick, [{ uiSharkView: 'glow' }], 'and is saved as uiSharkView');
  assert(V.failBanner && V.failBanner.hidden === false && /Could not save the stage view/.test(V.failBanner.text), `a failed save shows the save-error banner (got ${JSON.stringify(V.failBanner)})`);
  eq(V.failLog, true, 'and Logs say which setting failed');
}

process.stdout.write('\nS81: a saved shark look comes back after a restart\n');
{
  const L = (report.scenarios || {}).sharkLookSaved || {};
  const o = L.orion || {}; const b = L.badGlow || {}; const u = L.unknown || {};
  eq(o.started, true, 'the shark starts with uiSharkLook saved');
  eq(o.drawn, { name: 'Orion', hot: '#ffd1e8', deep: '#ff3fa4', core: 0.8 }, 'a saved Orion is drawn as Orion with its own glow (none saved)');
  eq([o.list, o.state], ['orion', 'orion'], 'and the Colours list and the shell start on Orion');
  eq(o.glow, o.ownGlow, 'and the glow controls start on Orion\'s own glow');
  eq([o.lookLine, o.glowLine], [false, false], 'with no fallback line in Logs');
  eq(b.drawn, { name: 'Veil', hot: '#ff8fd0', deep: '#7a3cff', core: 0.7 }, 'a bad saved glow gives the look\'s own glow in the drawing, not Dusk\'s');
  eq(b.glow, b.ownGlow, 'and in the glow controls, so the two agree');
  eq([b.list, b.glowLine, b.lookLine], ['veil', true, false], 'and Logs say the saved glow was not recognised');
  eq(u.drawn && u.drawn.name, 'Dusk', 'an unknown saved look falls back to Dusk');
  eq([u.list, u.state, u.lookLine], ['dusk', 'dusk', true], 'with the list on Dusk and a Logs line');
}

  process.stdout.write('\nIssue #974 (from #973): the shark starts again after a graphics reset, in the running app\n');
{
  const R = (report.scenarios || {}).sharkRestart || {};
  const rounds = Array.isArray(R.rounds) ? R.rounds : [];
  eq(R.started, true, 'the shark starts on the brain tab');
  eq(R.loseContext, true, 'the shark\'s canvas offers WEBGL_lose_context, so a real reset can be made');
  eq(rounds.length, 4, 'four resets are made in one session');
  for (let i = 0; i < 3; i++) {
    const r = rounds[i] || {};
    eq(r.lostNote, { text: 'The shark stopped (webgl-context-lost)', error: true }, `reset ${i + 1}: losing the graphics says the shark stopped, in the error colour`);
    eq(r.canvases, 1, `reset ${i + 1}: after the graphics come back there is exactly one canvas in the stage`);
    eq(r.newCanvas, true, `reset ${i + 1}: and it is a new canvas, not the lost one`);
    eq(r.newRenderer, true, `reset ${i + 1}: and a new renderer draws it`);
    eq(r.note, { text: 'The shark is drawing again', error: false }, `reset ${i + 1}: the stage says "The shark is drawing again", not in the error colour`);
    eq(r.logLine, true, `reset ${i + 1}: Logs say it started again (${i + 1} of 3)`);
  }
  const last = rounds[3] || {};
  eq(last.note, { text: 'The shark stopped after a graphics reset; it started again 3 times, so it stays off until Mako restarts', error: true }, 'reset 4: past the limit the stage says the shark stays off, in the error colour');
  eq(last.newRenderer, false, 'reset 4: and no new renderer starts');
  eq(last.logLine, true, 'reset 4: and Logs say it was refused at the limit');
  assert(typeof R.errorColour === 'string' && typeof R.plainColour === 'string' && R.errorColour !== R.plainColour, `the error colour differs from the plain note's colour (got ${JSON.stringify([R.errorColour, R.plainColour])})`);
  const O = R.oldCanvas || {};
  eq(O.started, true, 'old canvas: a fresh session\'s shark starts');
  eq(O.firstNote, 'The shark is drawing again', 'old canvas: the first reset starts the shark again');
  eq(O.afterOldLost, { text: 'The shark is drawing again', error: false, sameRenderer: true, clock: true }, 'old canvas: a "lost" event from the canvas the restart let go is ignored (the new shark keeps drawing)');
  eq(O.afterOldRestored, { sameRenderer: true, restarts: 1 }, 'old canvas: a "restored" event from it is ignored too, and uses up no restart');
  eq(O.secondNote, 'The shark is drawing again', 'old canvas: a second real reset straight after still starts the shark again');
  eq(O.restartsAfter, 2, 'old canvas: and that one counts as the second restart');
  eq(O.canvases, 1, 'old canvas: one canvas in the stage at the end');
}

process.stdout.write(`\nbrain-app-integration: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
