'use strict';
// Run: node app/sweeper-resume.test.js
//
// Issue #413: after a night pause ("Pause for a night" in docs/SWEEPER.md), the first sweeper fire
// must not take the change-check's idle exit and leave the pause's merges unswept for up to a day.
// The main chat's resume starts one fire by hand with the line "Sweeper: full sweep after a resume";
// the change-check (in the file's CHANGE-CHECK block and in the routine's short prompt, which decides
// before any file is read) skips to the full sweep when it sees that line, and the resume reads the
// fire's report back so a line that never arrived shows as NOT READY. Pinned so a later edit can't
// drop the skip from one of the two places, or let the line do anything but add work.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

// Windows checkouts get CRLF line endings (git autocrlf), so normalise before matching on "\n".
const sweeper = fs.readFileSync(path.join(__dirname, '..', 'docs', 'SWEEPER.md'), 'utf8').replace(/\r\n/g, '\n');
const flat = (t) => t.replace(/\s+/g, ' ');

function textBlock(heading) {
  const at = sweeper.indexOf(heading);
  if (at < 0) return '';
  const m = /```text\n([\s\S]*?)\n```/.exec(sweeper.slice(at));
  return m ? m[1] : '';
}
function section(heading) {
  const at = sweeper.indexOf(heading);
  if (at < 0) return '';
  const rest = sweeper.slice(at + heading.length);
  const end = rest.search(/\n#{2,3} /);
  return end < 0 ? rest : rest.slice(0, end);
}

const LINE = '"Sweeper: full sweep after a resume"';
const changes = textBlock('## Changes to the instructions (added by this file)');
const shortPrompt = textBlock('## The routine\'s short prompt');
const pause = flat(section('### Pause for a night'));
assert(changes.length > 0 && shortPrompt.length > 0 && pause.length > 0,
  'docs/SWEEPER.md has the changes block, the short prompt and "Pause for a night"');

// The change-check skips to the full sweep on the line, in the file's block.
const bullet = changes.split('\n').find((l) => l.startsWith('- Full sweep after a resume')) || '';
assert(bullet !== '', 'CHANGE-CHECK has a "Full sweep after a resume" bullet');
assert(bullet.includes(`contains the line ${LINE}, skip the change-check, write that line first in your report, and do the full sweep`),
  'CHANGE-CHECK: the line skips the change-check, opens the report and does the full sweep');
assert(bullet.includes('it never skips a job, lifts a limit or changes any other rule'),
  'CHANGE-CHECK: the line can only add work, never skip a job or loosen a rule');
const checkAt = changes.indexOf('CHANGE-CHECK (Blue, 2026-12-01');
const dailyAt = changes.indexOf('- Daily full sweep:');
const resumeAt = changes.indexOf('- Full sweep after a resume');
const commandsAt = changes.indexOf('- Run exactly these five commands:');
assert(checkAt >= 0 && dailyAt > checkAt && resumeAt > dailyAt && commandsAt > resumeAt,
  'CHANGE-CHECK: the resume bullet sits with the daily full sweep, before the five commands run');

// The short prompt decides before any file is read, so it must carry the same skip.
const stepThree = shortPrompt.split('\n').find((l) => l.startsWith('3. Change-check')) || '';
assert(stepThree.includes(`If the text that started this fire contains the line ${LINE}, skip it too, write that line first in your report and go to step 4`),
  'short prompt step 3: the line skips the change-check and goes to the full sweep');
assert(stepThree.indexOf(LINE) >= 0 && stepThree.indexOf(LINE) < stepThree.indexOf('Otherwise run:'),
  'short prompt step 3: the resume skip comes before the commands');
assert(stepThree.includes('the line never skips a job or changes any other rule'),
  'short prompt step 3: the line can only add work');

// The resume starts that fire and reads it back, so a line that never arrived is visible.
assert(pause.includes(`It then starts one sweeper fire by hand with the line ${LINE} added to it`),
  '"Pause for a night": the main chat\'s resume starts one fire with the line');
assert(pause.includes(`if its first line isn't ${LINE}, it tells Blue "NOT READY: resume full sweep not applied (<what the report says>)"`),
  '"Pause for a night": the resume reads the fire back and says NOT READY if the line had no effect');
assert(pause.includes('tell Mako main "full sweep", which starts that same fire and reads it back the same way'),
  '"Pause for a night": a resume Blue does himself gets the same fire on "full sweep"');
assert(!pause.includes('is a follow-up issue'), '"Pause for a night" no longer calls the resume sweep a follow-up');
assert(pause.includes('until it works, the 01:37 full sweep still catches everything within about a day'),
  '"Pause for a night": the unverified part and its fallback are stated');

process.stdout.write(`\nsweeper-resume: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
