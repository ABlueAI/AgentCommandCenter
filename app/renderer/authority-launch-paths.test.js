'use strict';
// Run: node app/renderer/authority-launch-paths.test.js
// #503: Blue saw a Claude pane at High start like Medium (accept edits), not auto. This proves Mako's side of
// every launch path sends High and builds `--permission-mode auto`. The cause is Claude Code: with
// CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 it prints "Permission mode forced to default" and ignores the
// flag (docs/AUTHORITY-LEVELS.md). The Logs line that says so is checked here too.

const fs = require('fs');
const path = require('path');
const { applyAuthority, authorityArgs, postLaunchModeSwitch } = require('../authority-level');

let passed = 0, failed = 0;
const eq2 = (a, b, label) => assert(a === b, `${label} (got ${JSON.stringify(a)})`);
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

process.stdout.write('\nrenderer: every pane start sends the level Blue picked\n');
// Every launch and resume path funnels through openInAppTerminal (New agent, Resume and Start fresh,
// the Agents list, + Shell, the Reviewer, Video Scout), which makes the one ptyStart call.
const starts = app.match(/cc\.ptyStart\(/g) || [];
assert(starts.length === 1, `app.js has exactly one ptyStart call (got ${starts.length})`);
const startCall = (app.match(/cc\.ptyStart\(id, \{[^\n]*\}\);/) || [''])[0];
assert(/\bauthority: state\.authority\b/.test(startCall), 'it sends authority: state.authority');
assert(/\bresumeSessionId: opts\.resumeSessionId\b/.test(startCall), 'a resume goes through the same call, with the same authority');
assert(!/openInAppTerminal\(\{[^}]*\bauthority\s*:/.test(app), 'no caller passes its own authority, so none can send a different level');
assert(/state\.authority = a\.level;/.test(app) && /state\.authority = window\.ccAuthorityChoice\.normalizeLevel\(e\.target\.value\)\.level;/.test(app),
  'the level comes from the saved setting at boot and from the toolbar selector');

process.stdout.write('\nrenderer: the post-launch mode switch (#510)\n');
// #503's "press Shift+Tab three times" notice is replaced by the switch's own result line.
assert(!/launchNotice|authorityNotice/.test(app), "#503's launch notice is gone");
const thenBlock = (app.match(/acknowledgeStart\(\{ ok: true, id \}\);[\s\S]*?if \(admissionView\) await admissionView\.refresh\(\);/) || [''])[0];
assert(/paneData\.ptyState = 'running';[\s\S]*startModeSwitch\(res\.modeSwitch\);/.test(thenBlock),
  'the switch starts only after main accepted the start, with the mode main named, once the pane is running');
assert((app.match(/startModeSwitch\(/g) || []).length === 1, 'it is called from that one place only');
const fn = (app.match(/const startModeSwitch = \(target\) => \{[\s\S]*?\n  \};/) || [''])[0];
assert(/o\.cli !== 'claude' \|\| o\.fenced \|\| paneCli !== 'claude' \|\| !sw\.TARGETS\.includes\(target\)/.test(fn),
  'the renderer also refuses a shell, another CLI, a fenced role or an unknown mode, whatever main said');
assert(/mode switch NOT started/.test(fn), 'and says so in the Logs tab when it refuses');
assert(/readRows: \(\) => sw\.xtermRows\(term\)/.test(fn), "it reads this pane's own screen");
assert(/cc\.ptyWrite\(id, data\)/.test(fn) && !/ptyWriteChunked|\.paste\(/.test(fn), "its keys go through main's one input chokepoint (pty-write), as a keystroke");
assert(/paneData\.ptyState !== 'running' \|\| term\.options\.disableStdin/.test(fn), 'it never writes to a pane that is not running');
assert(/appendLog\(sw\.resultLine\(label, result\)\)/.test(fn) && /setModeTag\(document, head, window\.ccPaneHeader\.describeModeTag\(result\.ok \? 'ok' : 'refused'/.test(fn),
  'every result goes to the Logs tab and the pane header');
assert(/const closeThisPane = \(\) => \{\r?\n\s*if \(!terms\.has\(id\)\) return;[^\n]*\r?\n\s*cancelModeSwitch\(\);/.test(app), 'closing the pane stops the switch');
assert(/cc\.onPtyExit\([\s\S]{0,120}t\.cancelModeSwitch\(\)/.test(app), 'an exited pane stops the switch');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
assert(/<script src="pane-header\.js"><\/script>[\s\S]{0,200}<script src="auto-mode-switch\.js"><\/script>/.test(html), 'index.html loads auto-mode-switch.js');

process.stdout.write('\nrenderer: fenced roles match main (#503)\n');
// The header and the notice treat a role as fenced from the renderer's ROLES table; main decides
// from FENCED_ROLES. The two lists must name the same roles.
const mainFenced = (main.match(/const FENCED_ROLES = new Set\(\[([^\]]*)\]\)/) || [, ''])[1]
  .split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean).sort();
const rolesBlock = (app.match(/const ROLES = \{([\s\S]*?)\n\};/) || [, ''])[1];
const rendererFenced = rolesBlock.split(/\r?\n/).filter((l) => /\bfenced: true\b/.test(l))
  .map((l) => (l.match(/^\s*'?([\w-]+)'?:/) || [, ''])[1]).filter(Boolean).sort();
assert(mainFenced.length === 4, `main names four fenced roles (got ${mainFenced.join(', ')})`);
assert(JSON.stringify(rendererFenced) === JSON.stringify(mainFenced), `the renderer's fenced roles are main's (got ${rendererFenced.join(', ')})`);
assert(/fenced: role \? ROLES\[role\]\.fenced === true : false/.test(app), 'the header options carry the fenced flag');

process.stdout.write('\nrenderer: the toolbar selector tooltip (#503, #510)\n');
const selectTitle = (html.match(/<select id="authoritySelect" title="([^"]*)"/) || [, ''])[1];
assert(/starts every pane in manual mode/.test(selectTitle) && /switches High and Medium panes after launch with Shift\+Tab \(issue #510\)/.test(selectTitle), 'it says panes start in manual mode and that Mako switches them');
assert(!/Shift\+Tab three times/.test(selectTitle), 'it no longer asks Blue to press Shift+Tab himself');

process.stdout.write('\nmain: the level reaches the command\n');
assert(/'cwd', 'cli', 'agent', 'role', 'authority',/.test(main), 'pty-start accepts the authority field');
assert(/applyAuthority\(launch, opts\.authority\)/.test(main), 'pty-start applies the level the renderer sent');
const launches = {
  'a bare claude pane (Agents list, New agent with Claude)': { ok: true, kind: 'cli', cli: 'claude', fenced: false },
  'a builder pane': { ok: true, kind: 'role', role: 'builder', cli: 'claude', fenced: false },
  'a reviewer pane': { ok: true, kind: 'role', role: 'reviewer', cli: 'claude', fenced: false },
};
for (const [name, launch] of Object.entries(launches)) {
  const r = applyAuthority(launch, 'high');
  assert(r.authority === 'high' && r.permissionMode === 'auto', `${name}: High maps to auto`);
  assert(/ --permission-mode auto$/.test(authorityArgs(r)), `${name}: the command ends its authority text with --permission-mode auto`);
}

process.stdout.write('\nmain: who gets the post-launch switch (#510)\n');
assert(/const modeSwitch = postLaunchModeSwitch\(launch\);[\s\S]{0,160}return \{ ok: true, id, modeSwitch \};/.test(main), "pty-start's answer carries main's own switch decision");
for (const [name, launch] of Object.entries(launches)) {
  eq2(postLaunchModeSwitch(applyAuthority(launch, 'high')), 'auto', `${name} at High: switch to auto`);
  eq2(postLaunchModeSwitch(applyAuthority(launch, 'medium')), 'acceptEdits', `${name} at Medium: switch to accept edits`);
  eq2(postLaunchModeSwitch(applyAuthority(launch, 'minimum')), null, `${name} at Minimum: no switch`);
}
const noSwitch = {
  'a fenced role (web-scout)': { ok: true, kind: 'role', role: 'web-scout', cli: 'claude', fenced: true },
  'a codex pane': { ok: true, kind: 'cli', cli: 'codex', fenced: false },
  'a gemini pane': { ok: true, kind: 'cli', cli: 'gemini', fenced: false },
  'a shell pane': { ok: true, kind: 'shell', fenced: false },
};
for (const [name, launch] of Object.entries(noSwitch)) {
  for (const level of ['minimum', 'medium', 'high']) eq2(postLaunchModeSwitch(applyAuthority(launch, level)), null, `${name} at ${level}: no switch`);
}
eq2(postLaunchModeSwitch(Object.assign({}, launches['a builder pane'], { authorityApplied: true, permissionMode: 'bypassPermissions' })), null, 'a mode outside main\'s table: no switch');
eq2(postLaunchModeSwitch(Object.assign({}, launches['a builder pane'], { authorityApplied: true, permissionMode: 'auto', fenced: true })), null, 'a fenced launch object: no switch, whatever its mode says');
eq2(postLaunchModeSwitch(null), null, 'no launch: no switch');

process.stdout.write('\nthe env scrub stays on (#510)\n');
const ptyEnv = fs.readFileSync(path.join(__dirname, '..', 'pty-env.js'), 'utf8');
const sw = fs.readFileSync(path.join(__dirname, 'auto-mode-switch.js'), 'utf8');
assert(/SUBPROCESS_SCRUB_ENV_KEY\]?\s*[:=]\s*'1'|\[SUBPROCESS_SCRUB_ENV_KEY\]: '1'/.test(ptyEnv), 'pty-env.js still sets the scrub to 1');
for (const [file, text] of [['main.js', main], ['pty-env.js', ptyEnv], ['renderer/app.js', app], ['renderer/auto-mode-switch.js', sw]]) {
  const code = text.replace(/\/\/[^\n]*/g, '');
  assert(!/SUBPROCESS_ENV_SCRUB['"]?\s*[:=]\s*['"]?0|SCRUB_ENV_KEY\]?\s*[:=]\s*['"]0/.test(code), `${file} never sets the scrub to 0`);
}

process.stdout.write(`\nauthority-launch-paths: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
