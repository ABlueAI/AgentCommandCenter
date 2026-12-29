'use strict';
// Run: node app/renderer/authority-launch-paths.test.js
// #503: Blue saw a Claude pane at High start like Medium (accept edits), not auto. This proves Mako's side of
// every launch path sends High and builds `--permission-mode auto`. The cause is Claude Code: with
// CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 it prints "Permission mode forced to default" and ignores the
// flag (docs/AUTHORITY-LEVELS.md). The Logs line that says so is checked here too.

const fs = require('fs');
const path = require('path');
const { applyAuthority, authorityArgs } = require('../authority-level');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

// Line endings are normalized: a Windows checkout (.gitattributes text=auto) has CRLF, and the
// checks below match whole lines with \n.
const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

process.stdout.write('\nrenderer: every pane start sends the level Blue picked\n');
// Every launch and resume path funnels through openInAppTerminal (New agent, Resume and Start fresh,
// the Agents list, + Shell, the Reviewer, Video Scout), which makes the one ptyStart call.
const starts = app.match(/cc\.ptyStart\(/g) || [];
assert(starts.length === 1, `app.js has exactly one ptyStart call (got ${starts.length})`);
const startCall = (app.match(/cc\.ptyStart\(id, \{[^\n]*\}\);/) || [''])[0];
assert(/\bauthority: state\.authority\b/.test(startCall), 'it sends authority: state.authority');
assert(/\bresumeSessionId: opts\.resumeSessionId\b/.test(startCall), 'a resume goes through the same call, with the same authority');
assert(!/openInAppTerminal\(\{[^}]*\bauthority\s*:/.test(app), 'no caller passes its own authority, so none can send a different level');
// The toolbar selector goes through createSavedLevel (authority-choice.js), which normalizes the
// value and, when its save fails, puts back the level last saved (worker A item 3i (1)).
assert(/state\.authority = a\.level;/.test(app) && /sel\.onchange = \(e\) => \{\n\s*level\.choose\(e\.target\.value\);/.test(app)
  && /createSavedLevel\(\{\n\s*saved: state\.authority,\n\s*save: \(l\) => cc\.saveSettings\(\{ authority: l \}\),\n\s*apply: \(l\) => \{ state\.authority = l; sel\.value = l; \},/.test(app),
  'the level comes from the saved setting at boot and from the toolbar selector');
// Item 3i (1): the projects folder button: a failed save says so and the repos are not reloaded.
{
  const at = app.indexOf("$('#changeRoot').onclick = async () => {");
  const body = at === -1 ? '' : app.slice(at, app.indexOf('\n  };', at));
  assert(/try \{ await cc\.saveSettings\(\{ projectsRoot: dir \}\); \}\n\s*catch \{/.test(body), 'the projects folder save is caught');
  const c = body.indexOf('catch {');
  const catchBody = body.slice(c, body.indexOf('\n    }', c));
  assert(/shell\.showNotice\('Could not save the projects folder/.test(catchBody) && /\n\s*return;$/.test(catchBody), 'a failed save shows a notice and stops there');
  assert(body.indexOf('await refreshRepos();') > c && c > 0, 'the repos are reloaded only after a save that worked');
}
assert((app.match(/state\.authority = /g) || []).length === 2, 'nothing else sets the level (the boot read and the selector\'s apply)');

process.stdout.write('\nrenderer: the High launch notice (#503)\n');
assert(/authorityNotice = window\.ccPaneHeader\.launchNotice\(headerOpts\);/.test(app), 'the notice is worked out from the same options as the header tag');
assert(/acknowledgeStart\(\{ ok: true, id \}\);\r?\n\s*if \(authorityNotice\) appendLog\(authorityNotice\);/.test(app),
  'it is logged once, only after main accepted the start');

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

process.stdout.write('\nrenderer: read-only roles get no notice because they cannot edit or run commands (#517)\n');
// launchNotice skips a read-only role: with only Read, Grep and Glob it has no edits or commands for
// auto mode to let through. If a read-only role's agent file ever gains a tool that edits or runs
// commands, the skip is wrong. This pins the repo copies in agent-roles/, not the deployed copies in
// ~/.claude/agents/ that a pane loads (scripts/sync-roles.ps1 copies them there).
const rendererReadOnly = rolesBlock.split(/\r?\n/).filter((l) => /\breadOnly: true\b/.test(l))
  .map((l) => (l.match(/^\s*'?([\w-]+)'?:/) || [, ''])[1]).filter(Boolean).sort();
assert(JSON.stringify(rendererReadOnly) === JSON.stringify(['codebase-scout', 'reviewer']), `the read-only roles are Codebase Scout and Reviewer (got ${rendererReadOnly.join(', ')})`);
for (const role of rendererReadOnly) {
  const file = fs.readFileSync(path.join(__dirname, '..', '..', 'agent-roles', role + '.md'), 'utf8');
  const tools = ((file.match(/^tools:\s*(.*)$/m) || [, ''])[1]).split(',').map((s) => s.trim()).filter(Boolean).sort();
  assert(JSON.stringify(tools) === JSON.stringify(['Glob', 'Grep', 'Read']), `${role}'s agent file grants only Read, Grep and Glob (got ${tools.join(', ')})`);
}
assert(/readOnly: role \? ROLES\[role\]\.readOnly === true : false/.test(app), 'the header options carry the readOnly flag the notice reads');

process.stdout.write('\nrenderer: every role without a worktree is read-only, fenced or Video Scout (#558 follow-up)\n');
// The comment over ROLES says where a role without a worktree runs: a target checkout (read-only),
// a fenced output sandbox (fenced) or Video Scout's own launch (video). A new role outside all three
// would run somewhere that comment, and the launch code in createAgent, don't describe. createAgent
// makes a worktree only when needsWorktree is true, so a role that leaves the key out counts as one
// without a worktree here too.
const roleLines = rolesBlock.split(/\r?\n/).filter((l) => /^\s*'?[\w-]+'?:\s*\{/.test(l));
const noWorktree = roleLines.filter((l) => !/\bneedsWorktree: true\b/.test(l));
assert(roleLines.length >= 8 && noWorktree.length >= 7, `fixture: the ROLES table lists its roles (${roleLines.length}, ${noWorktree.length} without a worktree)`);
const multiLine = roleLines.filter((l) => !/\}\s*,?\s*$/.test(l));
assert(multiLine.length === 0, `each role is written on one line, so these checks see all its flags (not: ${multiLine.map((l) => l.trim().split(':')[0]).join(', ')})`);
for (const l of noWorktree) {
  const name = (l.match(/^\s*'?([\w-]+)'?:/) || [, '?'])[1];
  assert(/\breadOnly: true\b|\bfenced: true\b|\bvideo: true\b/.test(l), `${name} runs in a checkout, a sandbox or Video Scout's own launch`);
}
assert(/needsWorktree=false roles make no worktree: the read-only roles run against a\r?\n\/\/ target checkout, the fenced roles in a fenced output sandbox, and Video Scout through its own\r?\n\/\/ launch \(launchVideoScout; main writes its output under VIDEO_SCOUT_RUN_ROOT\)\./.test(app),
  'the comment over ROLES says where those roles run');

process.stdout.write('\nrenderer: the toolbar selector tooltip (#503)\n');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const selectTitle = (html.match(/<select id="authoritySelect" title="([^"]*)"/) || [, ''])[1];
assert(/starts every pane in default mode/.test(selectTitle) && /High: starts like Medium, then Mako presses Shift\+Tab in the pane until it shows auto mode, and says in the Logs tab and on the pane's High tag if it couldn't \(issue #510\)\./.test(selectTitle),
  'it says panes start in default mode, and that Mako switches a High pane to auto and reports a failure');
assert(!/three times/.test(selectTitle), 'it no longer tells Blue to press Shift+Tab himself (#510)');
assert(!/Minimum: plan mode|High: auto mode/.test(selectTitle), 'it no longer says Minimum is plan mode or High is auto mode');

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

process.stdout.write('\n#510: main names the mode, the renderer switches to it\n');
assert(/const switchMode = modeToSwitchTo\(launch\);[\s\S]{0,200}return \{ ok: true, id, switchMode \};/.test(main),
  'pty-start returns the mode from main\'s own table (modeToSwitchTo of the classified launch)');
assert(/const \{ applyAuthority, authorityArgs, modeToSwitchTo \} = require\('\.\/authority-level'\);/.test(main), 'main takes it from authority-level.js');
assert((main.match(/switchMode/g) || []).length === 4, 'main sets switchMode in that one place only (declared, checked, logged, returned)');
assert(/if \(res\.switchMode\) startModeSwitch\(res\.switchMode\);/.test(app), 'the renderer switches only to the mode main returned');
assert((app.match(/startModeSwitch\(/g) || []).length === 2, 'one definition and one call: nothing else starts a switch');
const acceptBlock = (app.match(/acknowledgeStart\(\{ ok: true, id \}\);[\s\S]*?admissionView\.refresh\(\);/) || [''])[0];
assert(/if \(!terms\.has\(id\)\) return;[\s\S]*if \(paneData\.ptyState !== 'exited'\) \{[\s\S]*startModeSwitch/.test(acceptBlock),
  'it starts only after main accepted the start, for a pane still open whose process has not exited');
const switchFn = (app.match(/function startModeSwitch\(mode\) \{[\s\S]*?\n  \}\r?\n/) || [''])[0];
assert(/write: \(data\) => cc\.ptyWrite\(id, data\)/.test(switchFn), 'its keys go through pty-write, the same checked path as typing');
assert(/buf\.getLine\(buf\.baseY \+ i\)/.test(switchFn) && /i < term\.rows/.test(switchFn), 'it reads the live screen, not scrolled history');
assert(/appendLog\(`\[terminal \$\{id\}\] \$\{switcher\.describeResult\(r\)\}`\)/.test(switchFn) && /markModeSwitch\(head, r\)/.test(switchFn),
  'every outcome goes to the Logs tab and the pane\'s High tag');
assert(/if \(!switcher\) \{[\s\S]*?appendLog\([\s\S]*?markModeSwitch\(head, r\)[\s\S]*?return;/.test(switchFn), 'a missing module is reported, never skipped silently');
assert(/const noteBlueInput = \(\) => \{ if \(modeSwitch\) modeSwitch\.noteUserInput\(\); \};\r?\n\s*term\.onKey\(noteBlueInput\);/.test(app), 'a key Blue presses in the pane stops the switch');
assert(/if \(remap\.handled\) \{\r?\n\s*noteBlueInput\(\);/.test(app), 'so does a key the custom handler takes (Shift+Enter)');
assert(/const pasteFromClipboard = \(\) => \{ noteBlueInput\(\); clip\.pasteIntoPty\(\)/.test(app) && /handlePasteKey\(e, pasteFromClipboard\)/.test(app)
  && /else pasteFromClipboard\(\);/.test(app), 'so does a paste: Ctrl+V and right-click both go through pasteFromClipboard');
assert(/e\.stopImmediatePropagation\(\);\r?\n\s*noteBlueInput\(\);\r?\n\s*try \{ clip\.pasteText/.test(app), 'so does a native paste');
assert(/function stopModeSwitch\(id\) \{\r?\n\s*const t = terms\.get\(id\);\r?\n\s*if \(t && t\.modeSwitch\) t\.modeSwitch\.noteUserInput\(\);/.test(app), 'stopModeSwitch stops a pane\'s switch by id');
assert((app.match(/write: \(paneId, data\) => \{ stopModeSwitch\(paneId\); cc\.ptyWrite\(paneId, data\); \}/g) || []).length === 2
  && /createPauseAll\(\{\r?\n\s*write: \(paneId, data\) => \{ stopModeSwitch\(paneId\);/.test(app), 'Pause all and Interrupt stop it before they write');
assert(/else cancelPty\(\);\r?\n\s*if \(modeSwitch\) modeSwitch\.noteExit\('the pane closed'\);/.test(app), 'closing the pane stops it, saying so');
assert(/t\.ptyState = 'exited';\r?\n\s*if \(t\.modeSwitch\) t\.modeSwitch\.noteExit\('its process exited'\);/.test(app), 'the process exiting stops it, saying so');
const html510 = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
assert(html510.indexOf('<script src="permission-mode-switch.js"></script>') > 0
  && html510.indexOf('<script src="permission-mode-switch.js"></script>') < html510.indexOf('<script src="app.js"></script>'),
  'index.html loads the switch before app.js');

process.stdout.write(`\nauthority-launch-paths: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
