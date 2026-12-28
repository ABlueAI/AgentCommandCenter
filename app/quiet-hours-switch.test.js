'use strict';
// Run: node app/quiet-hours-switch.test.js
// Worker D item 3b: "Quiet hours can't be switched on". The top bar drew the switch but only Pause all
// was turned on (renderer/app.js). This checks that boot turns the switch on, that its words say what
// it does today, that read aloud and dictation never read the quiet state (so they still work while
// it is on), that main still holds pop-ups while it is on, and that the Windows e2e job clicks it for
// real (app/e2e/quiet-hours.js). The click, the banner and the restart are proved in that e2e run and
// in app/shell-nav-app-integration.test.js; holding and releasing pop-ups in
// app/pane-status/pane-status-notifications.test.js.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
// CRLF on a Windows checkout: compared with plain newlines.
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');

process.stdout.write('\nboot turns the switch on\n');
const app = read('app', 'renderer', 'app.js');
assert(/\n  connectPauseAll\(\);\n  connectQuietHours\(\);\n/.test(app), 'boot calls connectQuietHours() right after connectPauseAll(), before anything is awaited');
const fn = (app.split('\nfunction connectQuietHours() {\n')[1] || '').split('\n}\n')[0];
assert(fn !== '' && /shell\.enableSwitch\('quiet'\)/.test(fn), 'connectQuietHours turns the shell\'s quiet switch on');
assert(/REFUSED: the Quiet hours switch could not be turned on/.test(fn), 'and says so in Logs if the shell refuses');

process.stdout.write('\nits words say what it does today\n');
const N = require('./renderer/shell-nav.js');
const quiet = N.SETTINGS_SECTIONS.find((s) => s.id === 'quiet');
assert(quiet && /pop-ups wait and show when it ends/.test(quiet.pending) && /read aloud and dictation work as usual/.test(quiet.pending), 'the Settings page says pop-ups wait, and read aloud and dictation still work');
assert(quiet && !/\bS\d{2,3}\b|D-\d+/.test(quiet.pending) && !/turned on once/.test(quiet.pending), 'with no builders\' codes and no promise that is already built');
const nav = read('app', 'renderer', 'shell-nav.js');
const title = /id: 'makoQuiet'[^\n]*title: '([^']*)'/.exec(nav);
assert(title && !/\bS\d{2,3}\b/.test(title[1]), `the switch's tooltip has no builders' codes (${title ? title[1] : 'no title found'})`);

process.stdout.write('\nread aloud and dictation never read the quiet state\n');
assert(!/quietSince/.test(app) && !/getAttribute\('data-mako-quiet'\)/.test(app), 'app.js (read aloud, dictation and every pane control) never reads the quiet state');
const voice = fs.readdirSync(path.join(__dirname, 'renderer')).filter((f) => /^(tts|stt)[\w-]*\.js$/.test(f) && !f.endsWith('.test.js'));
for (const f of ['tts.js', 'tts-selection.js', 'tts-playback-queue.js', 'stt.js']) assert(voice.includes(f), `the voice file renderer/${f} is found`);
assert(voice.length >= 8, `every read-aloud and dictation file is checked (${voice.length} found)`);
for (const f of voice) assert(!/quiet/i.test(fs.readFileSync(path.join(__dirname, 'renderer', f), 'utf8')), `renderer/${f} never reads the quiet state`);
assert(/quietSince/.test(read('app', 'renderer', 'blocked-voice.js')), 'Mako\'s own spoken line (S81), which no click starts, does read it');
const taskbar = read('app', 'needs-you-taskbar.js').replace(/\/\/[^\n]*/g, '');
assert(!/quiet/i.test(taskbar), 'the taskbar dot never reads the quiet state (it still shows while quiet)');

process.stdout.write('\nmain still holds pop-ups while it is on\n');
const main = read('app', 'main.js');
assert(/isQuiet: \(\) => isQuietSince\(loadSettings\(\)\.uiQuietSince\)/.test(main), 'main reads the saved quiet state for pane pop-ups');
assert(/quiet hours just ended, so show the toasts they held/.test(main), 'and shows the held ones when it ends');

process.stdout.write('\nthe Windows e2e job clicks it for real\n');
const Q = require('./e2e/quiet-hours.js');
assert(Q.SCENARIO.id === 'quiet-hours-switch' && typeof Q.SCENARIO.run === 'function', 'the scenario is defined in its own file');
const src = read('app', 'e2e', 'quiet-hours.js');
assert(/page\.click\('#makoQuiet'\)/.test(src) && /page\.click\('#makoQuietEnd'\)/.test(src), 'it clicks the switch and End now with the mouse');
assert((src.match(/ctx\.launch\(/g) || []).length === 2 && /after a restart quiet hours are still on/.test(src), 'it restarts Mako and checks quiet hours held');
const ci = read('.github', 'workflows', 'ci.yml');
const job = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:'));
assert(/\n        run: node e2e\/quiet-hours\.js --artifacts e2e-artifacts\n/.test(job), 'CI\'s Windows e2e job runs it');

process.stdout.write(`\nquiet-hours-switch: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
