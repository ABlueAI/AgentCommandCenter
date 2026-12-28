'use strict';
// Run: node app/connector-launch.test.js
//
// S96: connected apps off at every launch, and the apps pane's launch (app/connector-launch.js).
// Also the LAUNCH-PATH INVARIANT: every source file that starts Claude Code uses the module, so a
// launch path added later without it fails here. No test uses a real connector.

const fs = require('fs');
const path = require('path');
const cl = require('./connector-launch');
const policy = require('./connector-policy');
const { buildPtyEnv } = require('./pty-env');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function throws(fn, re) {
  try { fn(); } catch (e) { return re ? re.test(e.message) : true; }
  return false;
}

// ---- off ----------------------------------------------------------------------------------------
{
  const off = cl.appsOffLaunch({});
  assert(JSON.stringify(off.flags) === '["--strict-mcp-config"]', 'off: the strict flag');
  assert(off.env.ENABLE_CLAUDEAI_MCP_SERVERS === 'false' && Object.keys(off.env).length === 1, 'off: the environment switch alone');
  assert(off.settings.disableClaudeAiConnectors === true && off.settings.syncClaudeAiPlugins === false, 'off: both settings switches');
  assert(cl.isAppsOff(off.settings), 'off: isAppsOff agrees');

  const role = { disableAllHooks: false, hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'x' }] }] } };
  const merged = cl.appsOffLaunch({ settings: role, denyRules: ['Read(//**/a.json)', 'Edit(//**/a.json)'] });
  assert(merged.settings.hooks.PreToolUse[0].hooks[0].command === 'x' && merged.settings.disableAllHooks === false,
    'off: a role\'s fence hook is kept in the one --settings');
  assert(JSON.stringify(merged.settings.permissions.deny) === '["Read(//**/a.json)","Edit(//**/a.json)"]',
    'off: the safe-phrase deny rules join the same settings');
  assert(role.permissions === undefined && !('disableClaudeAiConnectors' in role), 'off: the caller\'s object is not changed');
  merged.settings.hooks.PreToolUse[0].hooks[0].command = 'changed';
  assert(role.hooks.PreToolUse[0].hooks[0].command === 'x', 'off: the result shares nothing with the caller');

  const withDeny = cl.appsOffLaunch({ settings: { permissions: { deny: ['A'] } }, denyRules: ['A', 'B'] });
  assert(JSON.stringify(withDeny.settings.permissions.deny) === '["A","B"]', 'off: deny rules are merged without repeats');

  // A role (or any caller) can never turn apps back on through the merge.
  for (const key of ['allowedMcpServers', 'disableClaudeAiConnectors', 'syncClaudeAiPlugins', 'enabledMcpjsonServers', 'enableAllProjectMcpServers', 'deniedMcpServers']) {
    assert(throws(() => cl.appsOffLaunch({ settings: { [key]: key === 'disableClaudeAiConnectors' ? false : [] } }), /may not set/),
      `off: settings that set ${key} refuse`);
  }
  assert(throws(() => cl.appsOffLaunch({ settings: [] })) && throws(() => cl.appsOffLaunch({ settings: 'x' })),
    'off: settings that are not a plain object refuse');
  assert(throws(() => cl.appsOffLaunch({ denyRules: ['a\nb'] })) && throws(() => cl.appsOffLaunch({ denyRules: [1] })),
    'off: a malformed deny rule refuses');
  assert(throws(() => cl.appsOffLaunch({ settings: { permissions: 'x' } })), 'off: a malformed permissions entry refuses');
  assert(!cl.isAppsOff({ disableClaudeAiConnectors: true, syncClaudeAiPlugins: false, allowedMcpServers: [] })
    && !cl.isAppsOff({ disableClaudeAiConnectors: true }) && !cl.isAppsOff(null), 'isAppsOff: anything short of all switches is not off');
}

// ---- the environment: off for every pane, reserved against every ambient spelling ---------------
{
  const ambient = { enable_claudeai_mcp_servers: 'true', ENABLE_CLAUDEAI_MCP_SERVERS: 'true', Enable_ClaudeAI_MCP_Servers: '1', PATH: 'C:\\x' };
  for (const [label, args] of [
    ['an unfenced pane', { fencedRole: false }],
    ['a fenced pane', { fencedRole: true }],
    ['a Video Scout pane', { fencedRole: false, videoScout: true, geminiKey: 'g' }],
    ['a shell pane', { fencedRole: false, agentGit: false }],
  ]) {
    const env = buildPtyEnv({ baseEnv: ambient, paneStatusEnv: {}, ...args });
    const names = Object.keys(env).filter((n) => n.toUpperCase() === 'ENABLE_CLAUDEAI_MCP_SERVERS');
    assert(names.length === 1 && env.ENABLE_CLAUDEAI_MCP_SERVERS === 'false', `env: ${label} gets ENABLE_CLAUDEAI_MCP_SERVERS=false and no ambient variant`);
  }
  const apps = buildPtyEnv({ baseEnv: { ...ambient, NODE_OPTIONS: '--require x', node_path: 'y', GH_TOKEN: 't', USERPROFILE: 'C:\\u' }, paneStatusEnv: {}, fencedRole: false, appsPane: true, agentGit: true, agentGitToken: 'tok' });
  assert(!Object.keys(apps).some((n) => n.toUpperCase() === 'ENABLE_CLAUDEAI_MCP_SERVERS'),
    'env: the apps pane has no off switch and no ambient spelling of it');
  assert(apps.NODE_OPTIONS === '' && apps.NODE_PATH === '' && !('node_path' in apps) && apps.CLAUDE_CODE_SKIP_PROMPT_HISTORY === '1',
    'env: the apps pane clears Node\'s preload switches and saves no prompt history');
  assert(!('GH_TOKEN' in apps) && !('GIT_CONFIG_COUNT' in apps) && apps.USERPROFILE === 'C:\\u' && apps.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === '1',
    'env: the apps pane starts from Tier 1 only (no token, no git identity), with the scrub');
  const notApps = buildPtyEnv({ baseEnv: {}, paneStatusEnv: {}, fencedRole: false, appsPane: 'true' });
  assert(notApps.ENABLE_CLAUDEAI_MCP_SERVERS === 'false', 'env: only a strict true makes a pane the apps pane');
}

// ---- nothing outside the launch changes -------------------------------------------------------
{
  const before = JSON.stringify(process.env);
  buildPtyEnv({ baseEnv: process.env, paneStatusEnv: {}, fencedRole: false });
  buildPtyEnv({ baseEnv: process.env, paneStatusEnv: {}, fencedRole: false, appsPane: true });
  cl.appsOffLaunch({ settings: { hooks: {} }, denyRules: ['Read(x)'] });
  assert(JSON.stringify(process.env) === before && !('ENABLE_CLAUDEAI_MCP_SERVERS' in process.env && process.env.ENABLE_CLAUDEAI_MCP_SERVERS === 'false' && !before.includes('ENABLE_CLAUDEAI_MCP_SERVERS')),
    'no change to the main process environment: the switches go only into the pane\'s own copy');
  const src = fs.readFileSync(path.join(__dirname, 'connector-launch.js'), 'utf8');
  assert(!/require\(\s*['"](?:node:)?(?:fs|child_process|electron)['"]\s*\)/.test(src) && !/process\.env/.test(src.replace(/^\s*\/\/.*$/gm, '')),
    'the module is pure: it writes no settings file and reads no environment');
}

// ---- version floor ------------------------------------------------------------------------------
{
  assert(cl.parseClaudeVersion('2.1.355 (Claude Code)\n') === '2.1.355' && cl.parseClaudeVersion('2.1.352') === '2.1.352', 'version: read from claude --version');
  assert(cl.parseClaudeVersion('garbage') === null && cl.parseClaudeVersion('') === null && cl.parseClaudeVersion(null) === null, 'version: anything else is unreadable');
  assert(cl.checkClaudeVersion('2.1.357').ok && cl.checkClaudeVersion('2.1.360').ok && cl.checkClaudeVersion('3.0.0').ok, 'version: 2.1.357 and newer pass');
  const old = cl.checkClaudeVersion('2.1.356');
  assert(!old.ok && /older than 2\.1\.357/.test(old.reason), 'version: older refuses, in plain words (2.1.356 too: the deny list was checked on 2.1.357)');
  assert(!cl.checkClaudeVersion('2.1.352').ok, 'version: the old floor 2.1.352 now refuses');
  assert(!cl.checkClaudeVersion(null).ok && !cl.checkClaudeVersion('2.1').ok, 'version: an unreadable version refuses');
}

// ---- the apps pane's launch ---------------------------------------------------------------------
const drive = policy.getApp('google-drive');
const guard = {
  nodeExe: 'C:\\Program Files\\nodejs\\node.exe',
  guardScript: 'C:\\Program Files\\Mako\\scripts\\hooks\\connector-guard.js',
  listFile: 'D:\\MakoData\\connected-apps\\lists\\apps-7.json',
  paneId: 'apps-7',
  listSha256: 'a'.repeat(64),
};
{
  const launch = cl.appsPaneLaunch({ apps: [drive], neverDenyRules: policy.neverToolDenyRules(), guard });
  const s = launch.settings;
  assert(JSON.stringify(s.allowedMcpServers) === JSON.stringify([{ serverUrl: drive.serverUrl }]), 'apps pane: only the ticked app, by server address');
  assert(!launch.flags.includes('--strict-mcp-config') && !('disableClaudeAiConnectors' in s)
    && !('ENABLE_CLAUDEAI_MCP_SERVERS' in launch.env), 'apps pane: none of the switches that would hide the ticked app');
  // The approved design (Mako main's test of 2026-12-23): no other Claude session's messages, and no
  // plugins synced from the Claude account.
  assert(s.crossSessionInbound === 'refuse', 'apps pane: messages from other Claude sessions are refused');
  assert(s.syncClaudeAiPlugins === false, 'apps pane: plugins from the Claude account are not synced');
  // Claude Code 2.1.357 has no LS, MultiEdit, NotebookRead or SlashCommand, and warned on each deny rule.
  for (const gone of cl.APPS_PANE_RETIRED) {
    assert(!s.permissions.deny.includes(gone) && !cl.APPS_PANE_DENY.includes(gone), `apps pane: no deny rule for ${gone}, a tool Claude Code no longer has`);
  }
  const toolsAt = launch.flags.indexOf('--tools');
  assert(toolsAt !== -1 && launch.flags[toolsAt + 1] === 'ToolSearch' && launch.flags.includes('--no-chrome'),
    'apps pane: only ToolSearch, and no browser');
  // Issue #1142: no settings file of the user, the project or the folder is read, so the list above is whole.
  const sourcesAt = launch.flags.indexOf('--setting-sources');
  assert(sourcesAt !== -1 && launch.flags[sourcesAt + 1] === '' && launch.flags.indexOf('--setting-sources', sourcesAt + 1) === -1,
    'apps pane: no settings file is loaded beside its own --settings');
  const effortAt = launch.flags.indexOf('--effort');
  assert(effortAt !== -1 && launch.flags[effortAt + 1] === 'medium' && launch.flags.indexOf('--effort', effortAt + 1) === -1,
    'apps pane: Mako passes one effort level, medium (AGENTS.md: effort on every launch)');
  for (const tool of ['Read', 'Glob', 'Grep', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch', 'Agent', 'Task', 'Skill', 'Write', 'Edit', 'NotebookEdit',
    'SendMessage', 'PushNotification', 'ReadMcpResourceTool', 'ListMcpResourcesTool', 'McpEvents', 'Workflow',
    // Every built-in tool that can publish (Blue's first use, 2026-12-22).
    'SendUserFile', 'RemoteTrigger', 'Artifact', 'ArtifactComments', 'ArtifactData', 'ArtifactCheck', 'SavePlugin']) {
    assert(s.permissions.deny.includes(tool) && !launch.flags[toolsAt + 1].split(',').includes(tool), `apps pane: ${tool} is denied by bare name and not in --tools`);
  }
  assert(policy.neverToolDenyRules().every((r) => s.permissions.deny.includes(r)), 'apps pane: S99\'s never-allowed tool rules are the second wall');
  assert(s.permissions.denyInsteadOfPrompting === true && s.permissions.blockReadsOutsideWorkingDirectories === true,
    'apps pane: no pop-ups, and no reads outside its own folder');
  assert(s.disableAllHooks === false && s.env.NODE_OPTIONS === '' && s.env.NODE_PATH === '', 'apps pane: hooks stay on and Node preloads are cleared in the settings too');
  const pre = s.hooks.PreToolUse;
  assert(Object.keys(s.hooks).join() === 'PreToolUse' && pre.length === 1 && pre[0].matcher === 'mcp__.*'
    && pre[0].hooks.length === 1 && pre[0].hooks[0].onFailure === 'block' && pre[0].hooks[0].type === 'command',
    'apps pane: one PreToolUse guard on mcp__.*, blocking on failure');
  assert(pre[0].hooks[0].command === `"${guard.nodeExe}" "${guard.guardScript}" "${guard.listFile}" apps-7 ${'a'.repeat(64)}`,
    'apps pane: the guard command names node, the guard, the list, the pane and its fingerprint');
  assert(launch.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY === '1', 'apps pane: no saved prompt history');
  assert(!JSON.stringify(launch).includes('mcp__claude_ai_Google_Drive__share_file"') || s.permissions.deny.some((r) => r.includes('share_file')),
    'apps pane: a never-allowed Drive tool is only ever named as denied');

  // The opening check (worker E's queue, 2026-12-24): the pane says plainly which ticked app has no tools.
  {
    const { isSafeOpeningPrompt } = require('./opening-prompt');
    const canva = policy.getApp('canva');
    const p1 = launch.prompt;
    assert(typeof p1 === 'string' && isSafeOpeningPrompt(p1), 'apps pane: the opening check holds to the plain-character prompt rule');
    assert(p1.includes('Google Drive (tools named mcp__claude_ai_Google_Drive__') && !p1.includes('Canva'), 'apps pane: the check names only the ticked app, by its tool prefix');
    assert(/use ToolSearch/.test(p1) && /call no app tool/.test(p1), 'apps pane: the check looks with ToolSearch and calls no app tool');
    assert(p1.endsWith(cl.NOT_LINKED_LINE) && /not linked, or its tools did not load/.test(cl.NOT_LINKED_LINE)
      && /claude\.ai\/customize\/connectors/.test(cl.NOT_LINKED_LINE) && /agents' own account, never Blue's own/.test(cl.NOT_LINKED_LINE),
      'apps pane: an app with no tools is named as not linked, with where to link it and which account (D-180)');
    const both = cl.appsPaneLaunch({ apps: [drive, canva], neverDenyRules: policy.neverToolDenyRules(), guard }).prompt;
    assert(both.includes('Google Drive (tools named mcp__claude_ai_Google_Drive__') && both.includes('Canva (tools named mcp__claude_ai_Canva__')
      && isSafeOpeningPrompt(both), 'apps pane: with two apps ticked the check names both');
    assert(cl.appsPaneOpeningPrompt([canva]).includes('Canva (tools named mcp__claude_ai_Canva__'), 'apps pane: Canva alone is checked too');
    assert(throws(() => cl.appsPaneOpeningPrompt([{ ...canva, label: 'Canva"; calc' }]), /no valid name/), 'apps pane: a label with a quote refuses');
    assert(throws(() => cl.appsPaneOpeningPrompt([{ ...canva, toolPrefix: 'mcp__x__ $(calc)' }]), /no valid tool prefix/), 'apps pane: a bad tool prefix refuses');
    assert(throws(() => cl.appsPaneOpeningPrompt([]), /No app is ticked/), 'apps pane: no app, no check');
  }

  // Fail closed.
  assert(throws(() => cl.appsPaneLaunch({ apps: [], neverDenyRules: [], guard }), /No app is ticked/), 'apps pane: no ticked app refuses');
  assert(throws(() => cl.appsPaneLaunch({ apps: [drive, drive], neverDenyRules: [], guard }), /twice/), 'apps pane: a repeated app refuses');
  assert(throws(() => cl.appsPaneLaunch({ apps: [{ serverUrl: 'http://drive' }], neverDenyRules: [], guard })), 'apps pane: a non-https server refuses');
  assert(throws(() => cl.appsPaneLaunch({ apps: [drive], neverDenyRules: [], guard: { ...guard, listSha256: 'x' } })), 'apps pane: a bad fingerprint refuses');
  assert(throws(() => cl.appsPaneLaunch({ apps: [drive], neverDenyRules: [], guard: { ...guard, paneId: 'a b' } })), 'apps pane: a bad pane id refuses');
  assert(throws(() => cl.appsPaneLaunch({ apps: [drive], neverDenyRules: [], guard: { ...guard, listFile: 'C:\\a"b' } })), 'apps pane: a quote in a path refuses');
  assert(throws(() => cl.appsPaneLaunch({ apps: [drive], neverDenyRules: [], guard: { ...guard, guardScript: 'C:\\$x' } })), 'apps pane: a $ in a path refuses');
  assert(throws(() => cl.appsPaneLaunch({ apps: [drive], neverDenyRules: [], guard: { ...guard, nodeExe: undefined } })), 'apps pane: no node path refuses (never a bare `node`)');
  assert(throws(() => cl.appsPaneLaunch({ apps: [drive], neverDenyRules: [], guard: undefined })), 'apps pane: no guard refuses');
}

// ---- the Drive folder link ----------------------------------------------------------------------
{
  const id = '1AbCdEfGhIjKlMnOpQrStUv';
  assert(cl.driveFolderIdFromLink(`https://drive.google.com/drive/folders/${id}`) === id, 'drive link: a folder link');
  assert(cl.driveFolderIdFromLink(`https://drive.google.com/drive/u/0/folders/${id}?usp=sharing`) === id, 'drive link: with an account number and a query');
  assert(cl.driveFolderIdFromLink(` ${id} `) === id, 'drive link: a bare id');
  for (const bad of ['', 'http://drive.google.com/drive/folders/' + id, 'https://evil.example/drive/folders/' + id,
    'https://drive.google.com/file/d/' + id, 'https://drive.google.com:444/drive/folders/' + id, 'short', null, 'https://drive.google.com/drive/folders/' + id + '/x']) {
    assert(cl.driveFolderIdFromLink(bad) === null, `drive link: ${JSON.stringify(bad)} is refused`);
  }
}

// ---- LAUNCH-PATH INVARIANT ------------------------------------------------------------------------
// Every app source file that names Claude Code's executable to start it must require
// connector-launch. Comment lines are skipped (they quote `claude --resume` and the like). A file that
// starts Claude Code only to read its version is listed here with its reason; nothing else is.
{
  const ROOT = __dirname;
  const SKIP_DIRS = new Set(['node_modules', 'vendor', 'test-fixtures', 'e2e', '.git']);
  const ALLOWED = new Map([
    ['pane-status/pane-status-version.js', 'runs only `claude --version`, which loads no MCP server or connector'],
    ['connector-launch.js', 'the module itself'],
  ]);
  const LAUNCH = /AGENT_CMD\.claude|locate\(\s*['"]claude['"]|resolve\(\s*['"]claude['"]|(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\(\s*['"`]claude|['"`]claude(?:\.exe|\.cmd)?['"`]\s*,\s*\[|['"`]claude --/;
  const files = [];
  (function walk(dir, rel) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), rel + e.name + '/'); }
      else if (e.name.endsWith('.js') && !e.name.endsWith('.test.js') && !/harness/.test(e.name)) files.push(rel + e.name);
    }
  })(ROOT, '');
  const code = (text) => text.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const launching = files.filter((f) => LAUNCH.test(code(fs.readFileSync(path.join(ROOT, f), 'utf8'))));
  assert(launching.includes('main.js') && launching.includes('claude-video-scout.js'), 'invariant: the scan finds the known launch paths (pty-start, Video Scout)');
  for (const f of launching) {
    if (ALLOWED.has(f)) { assert(true, `invariant: ${f} is allowed (${ALLOWED.get(f)})`); continue; }
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert(/require\(\s*['"]\.{1,2}\/(?:[\w.-]+\/)*connector-launch['"]\s*\)/.test(text), `invariant: ${f} starts Claude Code and uses app/connector-launch.js`);
  }
  // The scan itself catches a new path (negative control).
  assert(LAUNCH.test(code("const c = spawn('claude', ['-p']);")) && LAUNCH.test(code("execFile('claude.exe', ['--x'])")) && !LAUNCH.test(code('// claude --resume')),
    'invariant: the scan sees a new spawn of claude and skips a comment');

  // main.js: one place spawns a PTY for a pane's own launch line, plus the apps pane's and the
  // Composer pane's (S80 part 2c; its settings take appsOffLaunch's switches, composer-pane-host.test.js).
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const spawns = (main.match(/pty\.spawn\(/g) || []).length;
  assert(spawns === 3, `invariant: main.js spawns PTYs in exactly three places, pty-start, the apps pane and the Composer pane (found ${spawns})`);
  assert(/appsOffLaunch\(\{ settings: composerSettings\(\) \}\)/.test(fs.readFileSync(path.join(ROOT, 'composer', 'composer-pane-host.js'), 'utf8')),
    'invariant: the Composer pane\'s settings take the apps-off switches');
  const builder = main.slice(main.indexOf('function buildAgentCommand('), main.indexOf('// Video-scout: download a video'));
  const claudeUses = (builder.match(/AGENT_CMD\.claude/g) || []).length;
  const offUses = (builder.match(/appsOffArgs\(/g) || []).length;
  assert(claudeUses === 3 && offUses >= claudeUses, `invariant: each of buildAgentCommand's ${claudeUses} Claude commands adds apps off (${offUses})`);
  const vs = fs.readFileSync(path.join(ROOT, 'claude-video-scout.js'), 'utf8');
  assert(/connectorLaunch\.appsOffLaunch\(/.test(vs) && /\.\.\.APPS_OFF\.flags/.test(vs) && /\.\.\.APPS_OFF\.env/.test(vs) && /JSON\.stringify\(APPS_OFF\.settings\)/.test(vs),
    'invariant: Video Scout takes its flags, environment and settings from the module');
}

process.stdout.write(`\nconnector-launch: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
