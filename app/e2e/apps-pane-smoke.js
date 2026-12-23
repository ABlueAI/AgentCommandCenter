'use strict';
// S96: the apps pane in the real Mako window, for `first-window-smoke.js --apps-pane`.
//
// A stand-in Claude Code (app/e2e/stubs/claude-apps-stub.js) takes the real one's place: main's
// helper lookup is pointed at it for `claude` only, through electronApp.evaluate, as the cut checks
// stub shell.openExternal, and its `--version` answer is a fixed 2.1.355. Nothing in Mako's own
// code changes. The stand-in records what it was started with (its arguments, folder and the
// environment names that matter) and stays running like an interactive session. No real connector,
// no network, no Claude sign-in.
//
// It checks: the Connected apps screen draws; a script's click (no real input) can neither save a
// choice nor open the pane; Blue's real clicks save the choice and open the pane; the header names
// the apps that are on; the launch line has only ToolSearch, no browser, and
// none of the off switches, with S99's guard; the pane runs in a Mako-owned folder with no token
// and no saved prompt history; and closing the pane removes its list and folder.

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');

const FOLDER_ID = '1MakoSmokeDriveFolder0001';
const DRIVE_URL = 'https://drivemcp.googleapis.com/mcp/v1';
const STUB_VERSION = '2.1.355 (Claude Code)';
const STEP_MS = 15000;

function oneLine(e) { return String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 300); }

// The project and the stand-in, in the temporary profile. Returns what runAppsPaneChecks needs.
function prepareAppsPaneProfile(profile) {
  const projects = path.join(profile, 'projects');
  const repo = path.join(projects, 'shop');
  fs.mkdirSync(repo, { recursive: true });
  const git = helpers.path('git');
  helpers.execFileSync(git, ['init', '-q', repo]);
  helpers.execFileSync(git, ['-C', repo, '-c', 'user.name=mako-e2e', '-c', 'user.email=mako-e2e@invalid', 'commit', '-q', '--allow-empty', '-m', 'seed']);
  const bin = path.join(profile, 'bin');
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(__dirname, 'stubs', 'claude-apps-stub.js'), path.join(bin, 'claude-apps-stub.js'));
  const windows = process.platform === 'win32';
  const wrapper = path.join(bin, windows ? 'claude-apps.cmd' : 'claude-apps');
  fs.copyFileSync(path.join(__dirname, 'stubs', windows ? 'claude-apps.cmd' : 'claude-apps'), wrapper);
  if (!windows) fs.chmodSync(wrapper, 0o755);
  return { projects, repo, stub: wrapper, stubLog: path.join(bin, 'apps-stub.log') };
}

async function runAppsPaneChecks({ electronApp, page, userData, prepared, artifactsDir }) {
  const failures = [];
  const fail = (what) => failures.push(`apps pane: ${what}`);
  const status = () => page.evaluate(() => (document.getElementById('appsStatus') || {}).textContent || '');
  const waitStatus = async (re, label) => {
    try { await page.waitForFunction((src) => new RegExp(src).test((document.getElementById('appsStatus') || {}).textContent || ''), re.source, { timeout: STEP_MS }); return true; }
    catch { fail(`${label} (status: "${await status()}")`); return false; }
  };

  // The stand-in, for `claude` only. Node, which the guard runs on, is the real one Mako finds, or
  // the test runner's own when the runner has none in the fixed folders.
  await electronApp.evaluate((_e, { stub, version, nodeExe }) => {
    const h = process.mainModule.require('./helper-programs');
    const resolve = h.resolve;
    const execFile = h.execFile;
    h.resolve = (name) => {
      if (name === 'claude') return { ok: true, exe: stub };
      const found = resolve(name);
      return name === 'node' && !found.ok ? { ok: true, exe: nodeExe } : found;
    };
    h.execFile = (file, args, opts, cb) => {
      if (file === stub) { setImmediate(() => cb(null, `${version}\n`, '')); return null; }
      return execFile(file, args, opts, cb);
    };
  }, { stub: prepared.stub, version: STUB_VERSION, nodeExe: process.execPath });

  // 1. The screen draws for the selected project.
  const box = page.locator('#appsList input[type="checkbox"][data-app="google-drive"]');
  try { await box.waitFor({ state: 'visible', timeout: STEP_MS }); }
  catch (e) { fail(`the Google Drive tick box did not draw (${oneLine(e)})`); return failures; }
  try { await page.waitForFunction(() => !document.getElementById('appsPaneOpen').disabled, null, { timeout: STEP_MS }); }
  catch { fail('"Open apps pane" is not enabled for the selected project'); }
  if (await box.isChecked()) fail('a new project starts with Google Drive ticked');

  // 2. A script's click is not Blue's: no save.
  await page.evaluate(() => {
    const b = document.querySelector('#appsList input[data-app="google-drive"]');
    b.checked = true; b.dispatchEvent(new Event('change'));
  });
  await waitStatus(/your own click/, 'a script\'s tick was not refused');
  const profileFiles = () => (fs.existsSync(path.join(userData, 'connected-apps'))
    ? fs.readdirSync(path.join(userData, 'connected-apps')).filter((f) => f.startsWith('profile-')) : []);
  if (profileFiles().length !== 0) fail('a script\'s tick saved a choice');

  // 3. Blue's real input saves: the folder link (Enter), then the tick (a click).
  await page.fill('#appsDriveLink', `https://drive.google.com/drive/folders/${FOLDER_ID}`);
  await page.press('#appsDriveLink', 'Enter');
  await waitStatus(/Saved/, 'Enter in the folder link did not save it');
  await box.click();
  await waitStatus(/Saved\. Open an apps pane/, 'a real tick did not save Google Drive');
  if (profileFiles().length !== 1) fail(`the choice is not one file in Mako's user data (${profileFiles().length})`);

  // 4. A script's click on the button opens nothing.
  const panes = () => page.evaluate(() => document.querySelectorAll('.term-pane').length);
  const before = await panes();
  await page.waitForTimeout(3500); // past the gesture window of the real clicks above
  await page.evaluate(() => document.getElementById('appsPaneOpen').click());
  await waitStatus(/your own click on "Open apps pane"/, 'a script\'s click on the button was not refused');
  await page.waitForTimeout(500);
  if (fs.existsSync(prepared.stubLog)) fail('a script\'s click started Claude Code');
  if ((await panes()) !== before) fail('a script\'s click left a pane behind');

  // 5. Blue's click opens it.
  await page.locator('#appsPaneOpen').click();
  try {
    await page.waitForFunction(() => [...document.querySelectorAll('.apps-tag.apps-on')].some((n) => n.textContent === 'apps: Google Drive'), null, { timeout: STEP_MS });
  } catch { fail(`the pane header does not name Google Drive (status: "${await status()}")`); }
  let call = null;
  const end = Date.now() + STEP_MS;
  while (!call && Date.now() < end) {
    if (fs.existsSync(prepared.stubLog)) {
      const lines = fs.readFileSync(prepared.stubLog, 'utf8').split('\n').filter(Boolean);
      if (lines.length) call = JSON.parse(lines[0]);
    }
    if (!call) await new Promise((r) => setTimeout(r, 100));
  }
  if (!call) { fail('the stand-in Claude Code never started'); return failures; }
  const argv = call.argv;
  const after = (flag) => { const i = argv.indexOf(flag); return i === -1 ? undefined : argv[i + 1]; };
  if (after('--tools') !== 'ToolSearch') fail(`--tools is ${after('--tools')}`);
  if (after('--effort') !== 'medium') fail(`--effort is ${after('--effort')}`);
  if (!argv.includes('--no-chrome')) fail('no --no-chrome');
  if (argv.includes('--strict-mcp-config')) fail('the apps pane has --strict-mcp-config (it would hide the ticked app)');
  let settings = null;
  try { settings = JSON.parse(after('--settings')); } catch (e) { fail(`--settings is not JSON (${oneLine(e)})`); }
  if (settings) {
    if (JSON.stringify(settings.allowedMcpServers) !== JSON.stringify([{ serverUrl: DRIVE_URL }])) fail(`allowedMcpServers is ${JSON.stringify(settings.allowedMcpServers)}`);
    if ('disableClaudeAiConnectors' in settings || 'syncClaudeAiPlugins' in settings) fail('the apps pane carries an off switch');
    const pre = settings.hooks && settings.hooks.PreToolUse;
    if (!Array.isArray(pre) || pre.length !== 1 || pre[0].matcher !== 'mcp__.*' || pre[0].hooks[0].onFailure !== 'block') fail('the guard hook is not the one PreToolUse hook on mcp__.*, blocking');
    for (const t of ['Read', 'Glob', 'Grep', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch', 'Agent', 'Skill', 'Write', 'Edit']) {
      if (!settings.permissions.deny.includes(t)) fail(`${t} is not denied`);
    }
    if (settings.permissions.denyInsteadOfPrompting !== true || settings.permissions.blockReadsOutsideWorkingDirectories !== true) fail('pop-ups or outside reads are not off');
  }
  const rooms = path.join(userData, 'connected-apps', 'rooms');
  const rel = path.relative(fs.realpathSync(rooms), fs.realpathSync(call.cwd));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) fail(`the pane's folder ${call.cwd} is not a Mako-owned room`);
  if (call.env.ENABLE_CLAUDEAI_MCP_SERVERS !== null) fail('the apps pane has the off switch in its environment');
  if (call.env.NODE_OPTIONS !== '' || call.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY !== '1') fail(`NODE_OPTIONS ${JSON.stringify(call.env.NODE_OPTIONS)} / prompt history ${call.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY}`);
  if (call.env.GH_TOKEN !== null || call.env.GIT_CONFIG_COUNT !== null) fail('the apps pane has a token or a git identity');
  if (call.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB !== '1') fail('the env scrub is off');

  if (artifactsDir) {
    try { fs.mkdirSync(artifactsDir, { recursive: true }); await page.screenshot({ path: path.join(artifactsDir, 'apps-pane.png'), timeout: 10000 }); }
    catch (e) { fail(`screenshot: ${oneLine(e)}`); }
  }

  // 6. Closing ends it.
  const live = path.join(userData, 'connected-apps', 'live');
  if (!fs.existsSync(live) || fs.readdirSync(live).length !== 2) fail('the open pane has no list and guard copy in user data');
  try {
    await page.locator('.term-pane:has(.apps-tag.apps-on) .x').first().click();
    const endClose = Date.now() + STEP_MS;
    while (Date.now() < endClose && (fs.readdirSync(live).length || fs.readdirSync(rooms).length)) await new Promise((r) => setTimeout(r, 100));
    if (fs.readdirSync(live).length || fs.readdirSync(rooms).length) fail('closing the pane left its list or folder');
  } catch (e) { fail(`closing the pane: ${oneLine(e)}`); }

  // 7. Every other pane says "apps off" in its header (seen as it is drawn, so a shell that can't
  // start on this OS still counts: the header is built before the start).
  try {
    await page.evaluate(() => {
      window.__makoAppsOffSeen = false;
      const seen = () => [...document.querySelectorAll('.term-pane .apps-tag.apps-off')].some((n) => n.textContent === 'apps off');
      new MutationObserver(() => { if (seen()) window.__makoAppsOffSeen = true; }).observe(document.body, { childList: true, subtree: true });
    });
    await page.locator('#newTermShell').click();
    await page.waitForFunction(() => window.__makoAppsOffSeen === true, null, { timeout: STEP_MS });
    if (artifactsDir) await page.screenshot({ path: path.join(artifactsDir, 'apps-off-pane.png'), timeout: 10000 }).catch(() => {});
  } catch (e) { fail(`a shell pane's header does not say "apps off" (${oneLine(e)})`); }
  return failures;
}

module.exports = { prepareAppsPaneProfile, runAppsPaneChecks, FOLDER_ID, STUB_VERSION };
