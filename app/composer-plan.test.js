'use strict';
// Run: node app/composer-plan.test.js
//
// Pins the Composer v1 build rows that PR #424 adds to docs/PLAN-1.1.md (D-104, Blue's 2026-12-06
// sign-off of docs/COMPOSER-V1.md), so a later edit can't silently drop a guard the plan relies on:
// S75 to S85 carry "Sensitive" (the plan sync labels the board from that word), S86 is Blue's
// acceptance, S80 and S86 are never READY (no runner or commander starts them before Blue hands over
// his vault material or does his working day (D-105); a claim or DONE is fine), S50 and S51 stay DROPPED into
// the new rows, each lane's order stays in the Needs cells,
// the title's session counts match the table, every build row points at the failure paths and guards
// in "S51 details", and checklist step 60 stays closed as replaced, never ticked as passed.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const repoRoot = path.join(__dirname, '..');
// Windows checkouts get CRLF line endings (git autocrlf), so normalise before matching on "\n".
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const { parsePlan } = require(path.join(repoRoot, '.github', 'scripts', 'plan-sync.js'));

const planText = read('docs', 'PLAN-1.1.md');
const sessions = parsePlan(planText);
const byId = new Map(sessions.map((s) => [s.id, s]));
// Fields as the plan sync itself reads them (parsePlan: id, session, doneWhen, needs, statusText...).
const field = (id, name) => (byId.get(id) || {})[name] || '';
const BUILD_ROWS = ['S75', 'S76', 'S77', 'S78', 'S79', 'S80', 'S81', 'S82', 'S83', 'S84', 'S85'];

process.stdout.write('\nComposer v1 plan rows (D-104, PR #424)\n');
for (const id of BUILD_ROWS) {
  assert(byId.has(id) && byId.get(id).sensitive, `${id} is a plan row marked sensitive`);
}
assert(byId.has('S86') && !byId.get('S86').sensitive, 'S86 (Blue\'s acceptance) is a plan row and not sensitive');
for (const [id, why] of [['S80', 'the role prompt and test set from his private folder (D-124 rec 1)'], ['S86', 'his working day (D-105)']]) {
  assert(byId.has(id) && byId.get(id).status.kind !== 'ready', `${id} is never READY, so nothing starts it before Blue (${why})`);
}
for (const id of ['S50', 'S51']) {
  assert(byId.get(id) && byId.get(id).status.kind === 'dropped', `${id} is DROPPED`);
}
assert(field('S51', 'statusText') === 'DROPPED (split into S75 to S86 by PR #424)', 'S51 says it was split into S75 to S86');
assert(field('S50', 'statusText') === 'DROPPED (folded into S86 by PR #424)', 'S50 says it was folded into S86');

// Each lane's order is carried in the Needs cells (one writer per file set at a time). The row it
// needs must be a list item ("S75, S76"), not just mentioned ("S75 (not S76; ...)").
for (const [id, before] of [['S76', 'S75'], ['S77', 'S76'], ['S78', 'S77'], ['S79', 'S78'], ['S80', 'S79'],
  ['S80', 'S85'], ['S83', 'S80'], ['S82', 'S81'], ['S84', 'S85'], ['S85', 'S75']]) {
  assert(new RegExp(`(^|, )${before}\\b`).test(field(id, 'needs')), `${id} needs ${before} (lane order)`);
}
assert(field('S86', 'needs') === 'S75 to S85, S91, S92, S93, S94, S97, issue #666 closed (S91\'s live wiring), checklist step 104 (Brain day)',
  'S86 needs every build row, S75 to S85, S91 to S94 and S97 (D-161), S91\'s live wiring (issue #666) and the Brain day before it (D-105)');

// Every build row but S75 points at the failure paths and guards in "S51 details", and each named
// row has an entry there.
const details = (planText.split('### S51 details')[1] || '').split('\n### ')[0];
assert(details.includes('**Failures refuse visibly**') && details.includes('**Guards are tested, not just declared**'),
  '"S51 details" lists the failure paths and the guards');
for (const id of BUILD_ROWS.slice(1)) {
  assert(field(id, 'doneWhen').includes('The failure paths and guards "S51 details" lists for this row are tested.'),
    `${id}'s done-when points at "S51 details"`);
  assert(new RegExp(`\\n  - ${id}: `).test(details), `"S51 details" has an entry for ${id}`);
}

// The title's counts match the table.
const title = planText.match(/^# Mako 1\.1: plan \((\d+) sessions, (\d+) active\)$/m);
const active = sessions.filter((s) => s.status.kind !== 'dropped').length;
assert(title && Number(title[1]) === sessions.length && Number(title[2]) === active,
  `the title's counts match the table (${title && title[1]}/${title && title[2]} vs ${sessions.length}/${active})`);

// The spec names the rows it is built by (whitespace joined, so a rewrap can't break the match).
const spec = read('docs', 'COMPOSER-V1.md').replace(/\s+/g, ' ');
assert(/\bBuild rows: S75 to S86 in docs\/PLAN-1\.1\.md/.test(spec), 'docs/COMPOSER-V1.md names its build rows S75 to S86');

// Weekend row R5: the spec's V14 aligns the Composer with the scheduled workers before S80 wires it,
// and S80's row carries it, so S80's builder can't miss one of the six changes, their guards or
// the metrics.
const v14 = (spec.match(/## V14\. Aligned with the scheduled workers.*?(?= ## )/) || [''])[0];
for (const [what, re] of [
  ['the wake notice from checked receipt fields', /wake notice[^.]*checked send path\. It is built only from checked fields/],
  ['the injection guard on a wake-notice turn', /the injection guard applies to the turn it starts: that turn can't start or raise anything above Tier 1 without Blue/],
  ['wait returning when Blue speaks', /`wait` also returns, before its timeout, as soon as Blue sends a message/],
  ['the slim worker role reading the brief and the pack', /slim worker role\.\*\* Worker panes get a short role file that reads the brief and the pack/],
  ['the brain fallback as a checked receipt field', /checked receipt field, `brain` \(`slim` or `fallback`\)/],
  ['the merge-order check and its fallback', /The merge-order check:\*\* the app runs AGENTS\.md's test-merges .*?If they can't run, it uses AGENTS\.md's fallback/],
  ['marking ready only when every step 5 condition holds, failing closed', /only when every condition in AGENTS\.md "How work flows" step 5 holds on its latest head\..*?Any condition it can't read .*?counts as not met/],
  ['comments posted by the app to the recorded PR, filtered', /the app posts it to the PR number it recorded for that lane, never one the worker names\. Before posting, the app refuses a text that holds Codex's handle/],
  ['Codex pass not a mark-ready condition', /Codex's pass is not one of them: marking ready is what starts Codex's review/],
  ['the agent account, its token and pacing', /never Blue's login\. The app's own writes and reads use the agent token .*?the Composer pane never gets it\. Worker panes keep S06's push identity.*?each one counts against AGENTS\.md "Agent-account pacing"/],
  ['the cap exemption limited to committed read-only reviewers', /only the read-only reviewers committed in the repository's `\.claude\/agents\/` on `main`.*?Any other subagent still counts/],
  ['one READY TO MERGE list reusing commander-read.js', /One READY TO MERGE list, computed by the app\.\*\*.*reuses `app\/commander-read\.js`/],
  ['a failed merge-list read shown, never empty', /A failed or partial read shows "merge list unavailable" with its error code, never an empty or an old list/],
  ['dependent lanes started by the app under their own tier', /Dependent lanes start by themselves\.\*\*.*under its own tier: Tier 1 starts by itself; Tier 2 still waits for "start" and Tier 3 for the phrase/],
  ['Pause all stopping dependent starts', /Pause all stops these starts too/],
  ['the same system as the workers, not a limit', /The same system as the workers: a more efficient process, not a limit\.\*\*.*?weekend row R7's files.*?weekend row\s+R6's rule gate.*?"read my mind\. would this\s+really be considered a limit or just a more efficient process\.".*?Neither caps the work, the number of agents/s],
  ['fallback kept as the script-failure signal only', /`brain`'s `fallback` stays the script-failure signal only; a lookup the pane chose is not counted as one/],
  ['the metrics', /tokens per lane, time per task .*how often Blue has to step in .*fell back to the full brain files/],
  ['the one loosening named, Tier 1 unchanged', /One of them loosens a V4 check, and only that one: review subagents leave the 3-agent count \(item 3\).*?Tier 1's command list is unchanged/],
]) assert(re.test(v14), `docs/COMPOSER-V1.md V14 states ${what} (R5)`);
assert(/Review subagents \(V14 item 3\) don't count toward the 3\./.test(spec), 'V3\'s fan-out rule points at V14 item 3 (R5)');
assert(/`git push` to its own branch, opening a draft PR\. Anything else asks/.test(spec), 'V4\'s Tier 1 command list is unchanged by V14 (R5)');
assert(/Weekend row R5 \(plan change, proposed, pending Blue\) adds docs\/COMPOSER-V1\.md "V14"/.test(field('S80', 'session')), 'S80\'s row carries V14 (R5)');
assert(/the Composer and its panes use the same system as the workers \(weekend rows R7's files and R6's rule gate\), a more efficient process .*never caps the work, the number of agents or what an agent may look up \(D-137\)/.test(field('S80', 'session')), 'S80\'s row carries V14 item 6, the same system as the workers (R5)');
const s80Done = field('S80', 'doneWhen');
for (const re of [/V14's wake notice carries only checked receipt fields/, /`wait` returns on Blue's message/,
  /refuses to mark a PR ready when any step 5 condition fails or can't be read/, /a PR comment goes only to the lane's recorded PR/,
  /a non-review subagent still counts toward the 3-agent cap/, /sets the receipt's `brain` field to `fallback`/,
  /never above its own tier/, /"merge list unavailable"/, /"tokens unknown"/]) {
  assert(re.test(s80Done), `S80's done-when tests ${re.source} (R5)`);
}

// Issue #597 item 2: S81's row says its plan card calls S79's phrase window, and the name it gives is
// the one the shipped view exports, so a rename can't leave the row pointing at nothing.
assert(/`window\.ccSafePhraseView\.askForLane`/.test(planText.split('\n').find((l) => l.startsWith('| S81 |')) || ''),
  'S81 row names window.ccSafePhraseView.askForLane (issue #597)');
// Issue #768: the phrases "pause all" and "resume all" (decision sheet 2026-11-16, COMPOSER-V1 V10) live in
// S81's row, so a later rewrite can't drop them again the way S19 shipped the button alone.
const s81Session = field('S81', 'session');
const s81Done = field('S81', 'doneWhen');
for (const [what, re] of [
  ['both phrases', /the phrases "pause all" and "resume all"/],
  ['the app handles them, not the Composer', /is handled by the app, with the Composer on or off \(Blue, 2026-12-29: "Q76 - 1"\), and sent to no pane and not to the Composer/],
  ['the dictated form still counts', /capital letters, spaces around it and one final full stop still count; anything longer doesn't/],
  ['a failed pause is shown, not swallowed', /a pause or resume that fails or is refused shows the failure in the brain tab and the Logs tab, naming the phrase/],
  ['the cheat sheet', /the cheat sheet lists both phrases in place of its note that spoken phrases come with the Composer, and keeps that note's sentence on sensitive phrases/],
]) assert(re.test(s81Session), `S81's row states ${what} (issue #768)`);
for (const [what, re] of [
  ['typed phrase pauses with the banner', /Typing "pause all" alone in the talk-or-type box pauses exactly as the button does, with the same "Paused since HH:MM" banner, and "resume all" resumes/],
  ['dictated phrase pauses', /a dictated "Pause all\." \(a stand-in Ctrl Space transcript\) pauses the same way/],
  ['it works with the Composer off too', /each typed and dictated phrase pauses and resumes with the Composer pane on and with it off \(tested both ways\)/],
  ['no pane write, no Composer send', /the phrase message reaches no pane write and no Composer send/],
  ['other text pauses nothing', /the phrase inside a longer message, or in text from a pane, a receipt or the Composer, pauses nothing/],
  ['a failure is shown', /a pause or resume that fails shows the failure naming the phrase and keeps the text/],
  ['the cheat sheet', /the cheat sheet lists both phrases \(tested\), with the Composer pane on and off, and still says sensitive phrases never appear there/],
]) assert(re.test(s81Done), `S81's done-when tests ${what} (issue #768)`);
const phraseView = require(path.join(repoRoot, 'app', 'renderer', 'safe-phrase-view.js'));
assert(typeof phraseView.askForLane === 'function' && globalThis.ccSafePhraseView === phraseView,
  'safe-phrase-view.js sets global ccSafePhraseView with an askForLane function, the call S81\'s row names');

// Checklist step 60 (the prototype day) is closed as replaced by S86, never ticked as passed.
const checklist = read('BLUE-CHECKLIST.md');
// A step is its first line plus its indented continuation lines, joined so a wrap can't break a match.
const step60 = checklist.split(/\n(?=\S)/).filter((b) => /^- (\[[ x]\] )?\*\*60\. /.test(b)).map((b) => b.replace(/\n\s+/g, ' '));
assert(step60.length === 1 && /^- \*\*60\. ~~[^\n]+~~ Replaced\.\*\* \*Replaced by S86 \(Composer v1 acceptance\), Blue 2026-12-06/.test(step60[0]),
  'checklist step 60 is closed as replaced by S86, not passed');
assert(!/\[x\]/i.test(step60[0] || ''), 'checklist step 60 is not ticked');
for (const n of [102, 103]) {
  assert(checklist.split('\n').filter((l) => new RegExp(`^- (\\[[ x]\\] )?\\*\\*${n}\\. `).test(l)).length === 1,
    `checklist step ${n} exists once`);
}

process.stdout.write(`\ncomposer-plan: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
