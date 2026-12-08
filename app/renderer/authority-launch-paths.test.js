'use strict';
// Run: node app/renderer/authority-launch-paths.test.js
// #503: Blue saw a Claude pane at High start in accept edits, not auto. This proves Mako's side of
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

process.stdout.write('\nrenderer: the High launch notice (#503)\n');
assert(/authorityNotice = window\.ccPaneHeader\.launchNotice\(headerOpts\);/.test(app), 'the notice is worked out from the same options as the header tag');
assert(/acknowledgeStart\(\{ ok: true, id \}\);\r?\n\s*if \(authorityNotice\) appendLog\(authorityNotice\);/.test(app),
  'it is logged once, only after main accepted the start');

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

process.stdout.write(`\nauthority-launch-paths: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
