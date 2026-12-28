'use strict';
// S96: the apps pane in the real Mako window, for `first-window-smoke.js --apps-pane`.
//
// A stand-in Claude Code (app/e2e/stubs/claude-apps-stub.js) takes the real one's place: main's
// helper lookup is pointed at it for `claude` only, through electronApp.evaluate, as the cut checks
// stub shell.openExternal, and its `--version` answer is a fixed 2.1.357. Nothing in Mako's own
// code changes. The stand-in records what it was started with (its arguments, folder and the
// environment names that matter) and stays running like an interactive session. No real connector,
// no network, no Claude sign-in.
//
// It checks: the Connected apps screen draws, with its two lines on the Google account; a script's
// click (no real input) can neither save a choice nor open the pane; Blue's first use in his order
// (tick, paste the link, click Open; a picture of each step) saves the choice and opens the pane;
// Claude Code's trust entry covers the pane's folder and nothing wider; the header names
// the apps that are on; the launch line has only ToolSearch, no browser, and
// none of the off switches, with S99's guard; the pane runs in a Mako-owned folder with no token
// and no saved prompt history; closing the pane removes its list and folder; none of Claude Code's
// settings files outside the pane and nothing in main's environment has changed by then; and a shell pane shows no
// apps tag.

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');
const { TRUST_FIELDS } = require('../claude-trust.js');

const FOLDER_ID = '1MakoSmokeDriveFolder0001';
const DRIVE_URL = 'https://drivemcp.googleapis.com/mcp/v1';
const STUB_VERSION = '2.1.357 (Claude Code)';
const STEP_MS = 15000;

function oneLine(e) { return String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 300); }

// S96: "no settings file outside the pane and no environment of Mako's main process changes (checked
// before and after)". Claude Code's own files in this run's home folder and in the project, each with
// something of Blue's in it that an apps pane must leave alone.
const OWN_SETTINGS = {
  '.claude.json': { numStartups: 3, mcpServers: { 'blues-own': { command: 'never-started' } } },
  '.claude/settings.json': { env: { BLUES_OWN: '1' } },
  '.claude/settings.local.json': { permissions: { allow: ['Read'] } },
};
const PROJECT_SETTINGS = { '.mcp.json': { mcpServers: { 'projects-own': { command: 'never-started' } } }, '.claude/settings.json': { env: { PROJECTS_OWN: '1' } } };
function writeSettings(root, files) {
  for (const [name, value] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), JSON.stringify(value, null, 2));
  }
}
// Every file under `.claude`, and those beside it (a leftover copy of `.claude.json` included), as
// { name: content }.
function settingsFiles(root) {
  const out = {};
  const add = (rel) => {
    const at = path.join(root, rel);
    if (!fs.existsSync(at)) return;
    if (fs.statSync(at).isDirectory()) fs.readdirSync(at).forEach((n) => add(`${rel}/${n}`));
    else out[rel] = fs.readFileSync(at, 'utf8');
  };
  ['.claude', '.mcp.json', ...fs.readdirSync(root).filter((n) => n.startsWith('.claude.json'))].forEach(add);
  return out;
}
// What changed between two readings, by name. `.claude.json` is compared without the one entry the
// apps pane writes on purpose: the trust of Mako's own rooms folder (isRooms), and nothing
// more than that trust.
function settingsChanges(before, after, isRooms) {
  const plain = (name, text) => {
    if (name !== '.claude.json' || text === undefined) return text;
    let o;
    try { o = JSON.parse(text); } catch (e) { throw new Error(`${name} is not valid JSON: ${oneLine(e)}`); }
    for (const k of Object.keys(o.projects || {})) if (isRooms(k) && JSON.stringify(o.projects[k]) === JSON.stringify(TRUST_FIELDS)) delete o.projects[k];
    if (o.projects && !Object.keys(o.projects).length) delete o.projects;
    return JSON.stringify(o);
  };
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((n) => plain(n, before[n]) !== plain(n, after[n]));
}

// The project and the stand-in, in the temporary profile. Returns what runAppsPaneChecks needs.
function prepareAppsPaneProfile(profile) {
  const projects = path.join(profile, 'projects');
  const repo = path.join(projects, 'shop');
  fs.mkdirSync(repo, { recursive: true });
  const git = helpers.path('git');
  helpers.execFileSync(git, ['init', '-q', repo]);
  helpers.execFileSync(git, ['-C', repo, '-c', 'user.name=mako-e2e', '-c', 'user.email=mako-e2e@invalid', 'commit', '-q', '--allow-empty', '-m', 'seed']);
  writeSettings(profile, OWN_SETTINGS);
  writeSettings(repo, PROJECT_SETTINGS);
  const bin = path.join(profile, 'bin');
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(__dirname, 'stubs', 'claude-apps-stub.js'), path.join(bin, 'claude-apps-stub.js'));
  const windows = process.platform === 'win32';
  const wrapper = path.join(bin, windows ? 'claude-apps.cmd' : 'claude-apps');
  fs.copyFileSync(path.join(__dirname, 'stubs', windows ? 'claude-apps.cmd' : 'claude-apps'), wrapper);
  if (!windows) fs.chmodSync(wrapper, 0o755);
  return { home: profile, projects, repo, stub: wrapper, stubLog: path.join(bin, 'apps-stub.log') };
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

  // Read before Blue's first click, and again after the last apps pane has closed (step 6).
  const mainEnv = () => electronApp.evaluate(() => ({ ...process.env }));
  const settingsBefore = { home: settingsFiles(prepared.home), project: settingsFiles(prepared.repo), env: await mainEnv() };
  for (const [where, files] of [['home', OWN_SETTINGS], ['project', PROJECT_SETTINGS]]) {
    for (const n of Object.keys(files)) if (!(n in settingsBefore[where])) fail(`the ${where} folder's ${n} was gone before the first click`);
  }

  // 1. The screen draws for the selected project.
  const box = page.locator('#appsList input[type="checkbox"][data-app="google-drive"]');
  try { await box.waitFor({ state: 'visible', timeout: STEP_MS }); }
  catch (e) { fail(`the Google Drive tick box did not draw (${oneLine(e)})`); return failures; }
  try { await page.waitForFunction(() => !document.getElementById('appsPaneOpen').disabled, null, { timeout: STEP_MS }); }
  catch { fail('"Open apps pane" is not enabled for the selected project'); }
  if (await box.isChecked()) fail('a new project starts with Google Drive ticked');

  const shot = async (name) => {
    if (!artifactsDir) return;
    try { fs.mkdirSync(artifactsDir, { recursive: true }); await page.screenshot({ path: path.join(artifactsDir, name), timeout: 10000 }); }
    catch (e) { fail(`screenshot ${name}: ${oneLine(e)}`); }
  };
  await shot('apps-step-0-screen.png');
  const profileFiles = () => (fs.existsSync(path.join(userData, 'connected-apps'))
    ? fs.readdirSync(path.join(userData, 'connected-apps')).filter((f) => f.startsWith('profile-')) : []);
  const panes = () => page.evaluate(() => document.querySelectorAll('.term-pane').length);

  // The screen says Drive must be linked in Claude first, and to link the agents' own account.
  const notes = await page.evaluate(() => ['appsDriveFirst', 'appsDriveAccount'].map((id) => {
    const n = document.getElementById(id); return n && n.offsetParent !== null ? n.textContent : null;
  }));
  // The address is a button that opens the browser (Mako main's test, 2026-12-23: it couldn't be clicked).
  if (notes[0] !== 'First link each app you tick in your Claude account: claude.ai/customize/connectors') fail(`the screen does not say to link each ticked app in Claude first (${notes[0]})`);
  if (!(await page.locator('#appsConnectorsLink').isVisible())) fail('the connectors address is not a visible button');
  if (notes[1] !== "Link the agents' own Google and Canva accounts there, not yours: the pane can read everything in a linked account.") fail(`the screen does not say to link the agents' own accounts (${notes[1]})`);
  // Nothing ticked: no Drive folder is asked for (worker E's queue, 2026-12-24).
  if (await page.locator('#appsDriveLink').isVisible()) fail('the Drive folder link shows with Google Drive unticked');

  // 2. A script's click is not Blue's: no save. (A script's tick first shows the Drive folder field
  // and sends nothing; once the link is filled, the second tick event is sent.)
  await page.evaluate(() => {
    const b = document.querySelector('#appsList input[data-app="google-drive"]');
    b.checked = true; b.dispatchEvent(new Event('change'));
  });
  await page.fill('#appsDriveLink', `https://drive.google.com/drive/folders/${FOLDER_ID}`);
  await page.evaluate(() => {
    document.querySelector('#appsList input[data-app="google-drive"]').dispatchEvent(new Event('change'));
  });
  await waitStatus(/your own click/, 'a script\'s tick was not refused');
  if (profileFiles().length !== 0) fail('a script\'s tick saved a choice');
  // The refusal reloads the saved choice: nothing ticked, no link.
  try { await page.waitForFunction(() => !document.querySelector('#appsList input[data-app="google-drive"]').checked && document.getElementById('appsDriveLink').value === '', null, { timeout: STEP_MS }); }
  catch { fail('the refused tick was not undone on the screen'); }

  // 3. A script's click on the button opens nothing.
  const before = await panes();
  await page.waitForTimeout(3500); // past the gesture window of any real input above
  await page.evaluate(() => document.getElementById('appsPaneOpen').click());
  await waitStatus(/your own click on "Open apps pane"/, 'a script\'s click on the button was not refused');
  await page.waitForTimeout(500);
  if (fs.existsSync(prepared.stubLog)) fail('a script\'s click started Claude Code');
  if ((await panes()) !== before) fail('a script\'s click left a pane behind');

  // 4. Blue's first use, in his order (2026-12-22): tick Google Drive first, then paste the folder
  // link (no Enter), then click Open apps pane. Each step is a picture.
  await box.click();
  await waitStatus(/^Next: paste the link/, 'ticking Google Drive first did not say the next step');
  if (!(await box.isChecked())) fail('ticking Google Drive before the link unticked it');
  if (await page.evaluate(() => /error/.test(document.getElementById('appsStatus').className))) fail('ticking Google Drive first shows a red message');
  await shot('apps-step-1-tick.png');
  await page.fill('#appsDriveLink', `https://drive.google.com/drive/folders/${FOLDER_ID}`);
  await shot('apps-step-2-paste.png');
  await page.locator('#appsPaneOpen').click();
  try {
    await page.waitForFunction(() => [...document.querySelectorAll('.apps-tag.apps-on')].some((n) => n.textContent === 'apps: Google Drive (if linked)'), null, { timeout: STEP_MS });
  } catch { fail(`the pane header does not name Google Drive (status: "${await status()}")`); }
  if (profileFiles().length !== 1) fail(`the choice is not one file in Mako's user data (${profileFiles().length})`);
  await shot('apps-step-3-open.png');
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
  // The opening check arrives as one argument, after --settings, through the Windows launch line.
  if (argv.indexOf('--settings') !== argv.length - 3 || !String(argv.at(-1)).startsWith("Mako's check before anything else.")
    || !String(argv.at(-1)).includes('Google Drive (tools named mcp__claude_ai_Google_Drive__')) fail(`the opening check is not the last argument (${JSON.stringify(argv.at(-1)).slice(0, 120)})`);
  if (argv.includes('--strict-mcp-config')) fail('the apps pane has --strict-mcp-config (it would hide the ticked app)');
  let settings = null;
  try { settings = JSON.parse(after('--settings')); } catch (e) { fail(`--settings is not JSON (${oneLine(e)})`); }
  if (settings) {
    if (JSON.stringify(settings.allowedMcpServers) !== JSON.stringify([{ serverUrl: DRIVE_URL }])) fail(`allowedMcpServers is ${JSON.stringify(settings.allowedMcpServers)}`);
    if ('disableClaudeAiConnectors' in settings) fail('the apps pane carries the switch that hides its app');
    if (settings.syncClaudeAiPlugins !== false) fail('the apps pane syncs plugins from the Claude account');
    if (settings.crossSessionInbound !== 'refuse') fail('the apps pane accepts messages from other Claude sessions');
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

  // Claude Code's folder trust: one entry for the parent rooms folder (it covers each pane's own
  // folder), so no "do you trust this folder?" (Blue's first use). The stand-in never asks, so the
  // written entry is what is checked, in the smoke's own home folder.
  try {
    const claudeJson = JSON.parse(fs.readFileSync(path.join(prepared.home, '.claude.json'), 'utf8'));
    const keys = Object.keys(claudeJson.projects || {});
    // main.js writes the folder as given and as its native real path (Windows expands 8.3 short
    // names there, and the runner's temp folder has one), so each spelling of the same folder counts.
    const spellings = new Set([rooms, fs.realpathSync(rooms), fs.realpathSync.native(rooms)].map((p) => p.replace(/\\/g, '/')));
    const roomsKey = rooms.replace(/\\/g, '/');
    const realKey = fs.realpathSync.native(rooms).replace(/\\/g, '/');
    if (!keys.includes(roomsKey) && !keys.includes(realKey)) fail(`no trust entry for the rooms folder (${keys.join(' | ')})`);
    for (const k of keys) {
      if (!spellings.has(k)) fail(`a trust entry for something else: ${k}`);
      else if (claudeJson.projects[k].hasTrustDialogAccepted !== true) fail(`the trust entry ${k} is not accepted`);
    }
    const cwdKey = call.cwd.replace(/\\/g, '/');
    if (!cwdKey.startsWith(`${roomsKey}/`) && !fs.realpathSync.native(call.cwd).replace(/\\/g, '/').startsWith(`${realKey}/`)) fail('the pane\'s folder is not inside the trusted rooms folder');
  } catch (e) { fail(`the trust entry: ${oneLine(e)}`); }

  // 5b. Off means off (Mako main's test, 2026-12-23): unticking Drive, with a real click, while the
  // apps pane is open closes that pane, its list and its folder, and the screen says so. Then it is
  // ticked and opened again for step 6.
  const live = path.join(userData, 'connected-apps', 'live');
  if (!fs.existsSync(live) || fs.readdirSync(live).length !== 2) fail('the open pane has no list and guard copy in user data');
  const appsTiles = () => page.evaluate(() => document.querySelectorAll('.term-pane:has(.apps-tag.apps-on)').length);
  try {
    await box.click();
    await waitStatus(/^Saved\. Apps are off for this project, and its open apps pane was closed\.$/, 'unticking Drive with the pane open did not say the pane was closed');
    const endOff = Date.now() + STEP_MS;
    while (Date.now() < endOff && (fs.readdirSync(live).length || fs.readdirSync(rooms).length)) await new Promise((r) => setTimeout(r, 100));
    if (fs.readdirSync(live).length || fs.readdirSync(rooms).length) fail('unticking Drive left the open pane\'s list or folder');
    try { await page.waitForFunction(() => document.querySelectorAll('.term-pane:has(.apps-tag.apps-on)').length === 0, null, { timeout: STEP_MS }); }
    catch { fail(`unticking Drive left the apps pane's tile (${await appsTiles()})`); }
    await shot('apps-step-4-unticked.png');
    await box.click();
    await waitStatus(/^Saved\. Open an apps pane to use them\.$/, 'ticking Drive again was not saved');
    await page.locator('#appsPaneOpen').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.apps-tag.apps-on')].some((n) => n.textContent === 'apps: Google Drive (if linked)'), null, { timeout: STEP_MS });
    const endOn = Date.now() + STEP_MS;
    while (Date.now() < endOn && fs.readdirSync(live).length !== 2) await new Promise((r) => setTimeout(r, 100));
  } catch (e) { fail(`unticking Drive with the pane open: ${oneLine(e)}`); }

  // 6. Closing ends it.
  if (!fs.existsSync(live) || fs.readdirSync(live).length !== 2) fail('the reopened pane has no list and guard copy in user data');
  try {
    await page.locator('.term-pane:has(.apps-tag.apps-on) .x').first().click();
    const endClose = Date.now() + STEP_MS;
    while (Date.now() < endClose && (fs.readdirSync(live).length || fs.readdirSync(rooms).length)) await new Promise((r) => setTimeout(r, 100));
    if (fs.readdirSync(live).length || fs.readdirSync(rooms).length) fail('closing the pane left its list or folder');
  } catch (e) { fail(`closing the pane: ${oneLine(e)}`); }

  // 6b. Nothing outside the pane has changed: Claude Code's files in the home folder and the project,
  // and main's environment.
  try {
    const roomsKeys = new Set([rooms, fs.realpathSync(rooms), fs.realpathSync.native(rooms)].map((p) => p.replace(/\\/g, '/')));
    const isRooms = (k) => roomsKeys.has(k);
    for (const [where, root] of [['home', prepared.home], ['project', prepared.repo]]) {
      const changed = settingsChanges(settingsBefore[where], settingsFiles(root), isRooms);
      if (changed.length) fail(`the apps pane changed Claude Code's files in the ${where} folder: ${changed.join(', ')}`);
    }
  } catch (e) { fail(`Claude Code's files before and after: ${oneLine(e)}`); }
  try {
    const envAfter = await mainEnv();
    const names = [...new Set([...Object.keys(settingsBefore.env), ...Object.keys(envAfter)])].filter((n) => settingsBefore.env[n] !== envAfter[n]);
    if (names.length) fail(`the apps pane changed main's environment: ${names.join(', ')}`);
  } catch (e) { fail(`main's environment before and after: ${oneLine(e)}`); }

  // 7. A shell pane says nothing about apps: Mako turns nothing off there (Blue's first use: Codex
  // panes said "apps off"). Seen as it is drawn, so a shell that can't start on this OS still counts.
  try {
    await page.evaluate(() => {
      window.__makoShellHead = null;
      const look = () => {
        const heads = [...document.querySelectorAll('.term-pane .term-head')].filter((h) => !h.querySelector('.apps-tag.apps-on'));
        if (heads.length) window.__makoShellHead = { tags: heads.map((h) => h.querySelectorAll('.apps-tag').length) };
      };
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
    });
    await page.locator('#newTermShell').click();
    await page.waitForFunction(() => window.__makoShellHead !== null, null, { timeout: STEP_MS });
    const seen = await page.evaluate(() => window.__makoShellHead);
    if (seen.tags.some((n) => n !== 0)) fail('a shell pane\'s header shows an apps tag');
    await shot('apps-shell-no-tag.png');
  } catch (e) { fail(`a shell pane's header (${oneLine(e)})`); }
  return failures;
}

module.exports = { prepareAppsPaneProfile, runAppsPaneChecks, FOLDER_ID, STUB_VERSION };
