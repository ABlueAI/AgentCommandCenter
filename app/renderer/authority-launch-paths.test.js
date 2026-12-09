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
assert(/starts every pane in default mode/.test(selectTitle) && /Shift\+Tab three times/.test(selectTitle), 'it says panes start in default mode and how to reach auto');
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

process.stdout.write(`\nauthority-launch-paths: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
