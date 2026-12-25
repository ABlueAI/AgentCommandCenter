'use strict';

// S80 part 2c (a): the Composer pane's start, main's side, with every dependency injected so it can
// be tested without Electron, a PTY or a real Claude Code.
//
//   COMPOSER_PANE_SETTING          the one settings.json key that turns it on; off unless it is
//                                  exactly `true`. It is not one of main.js's SETTING_KEYS, so the
//                                  window can't set it: only Blue's own edit of settings.json can
//   composerLaunchArgs(input)      the locked start command (docs/COMPOSER-CONTRACTS.md "The Composer
//                                  pane's launch flags (S80)", each flag checked on 2.1.355)
//   composerSettings()             what its --settings file holds: the deny rules and the allow
//                                  rule the dispatch tools need
//   createComposerPane(deps)       start(), onExit(paneId, code), stop(), status(): starts the one
//                                  Composer pane and starts it again after a crash, at most
//                                  MAX_RESTARTS times in RESTART_WINDOW_MS, then stops and says so
//
// Each start is a fresh pane id, a fresh dispatch token (composer-wiring.js openPane) and a fresh
// session id; the role file's <on_start> makes the Composer read the vault and STATUS.md again, so
// nothing is lost that the vault holds. An exit revokes the pane's token at once (closePane). This
// module spawns nothing itself: `startPane` is main's, and it kills nothing.

const path = require('path');

const COMPOSER_PANE_SETTING = 'composerPaneOn';
const MODEL = 'claude-opus-5-5';
const EFFORT = 'high';
// Agent carries the Sonnet triage helper; the subagents inherit the lock-down (verified on 2.1.355).
const TOOLS = 'Read,Grep,Glob,Agent';
const DISPATCH_ALLOW = 'mcp__mako-dispatch__*';
// Blocked outright, not "ask" (docs/COMPOSER-V1.md V1). --restricted and --tools already remove
// them; the deny rules are the second wall if either ever stops doing so.
const DENIED_TOOLS = Object.freeze(['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch']);
const RESTART_DELAYS_MS = Object.freeze([2000, 10000, 30000]);
const MAX_RESTARTS = RESTART_DELAYS_MS.length;
const RESTART_WINDOW_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_MCP_CONFIG_CHARS = 8000;

function absolute(p, name, platform) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  if (typeof p !== 'string' || !p || p.includes('\0') || /[\r\n]/.test(p) || !P.isAbsolute(p)) {
    throw new TypeError(`composer-pane: ${name} must be an absolute path`);
  }
  return p;
}

/**
 * input: { mcpConfig (the JSON text of composer-wiring.js mcpConfig), settingsFile, roleFile, vault,
 *          sessionId, platform }
 * Returns the argument list, in one place so a test pins it. No print mode: the pane is interactive.
 */
function composerLaunchArgs(input) {
  const i = input || {};
  const platform = i.platform || process.platform;
  if (typeof i.mcpConfig !== 'string' || !i.mcpConfig || i.mcpConfig.length > MAX_MCP_CONFIG_CHARS) {
    throw new TypeError('composer-pane: mcpConfig must be the dispatch server\'s config as JSON text');
  }
  let parsed;
  try { parsed = JSON.parse(i.mcpConfig); } catch { throw new TypeError('composer-pane: mcpConfig is not JSON'); }
  const servers = parsed && parsed.mcpServers && typeof parsed.mcpServers === 'object' ? Object.keys(parsed.mcpServers) : [];
  if (servers.length !== 1 || servers[0] !== 'mako-dispatch') {
    throw new TypeError('composer-pane: mcpConfig must name only the mako-dispatch server');
  }
  if (typeof i.sessionId !== 'string' || !UUID_RE.test(i.sessionId)) throw new TypeError('composer-pane: sessionId must be a UUID');
  return [
    '--restricted',
    '--tools', TOOLS,
    '--strict-mcp-config', '--mcp-config', i.mcpConfig,
    '--settings', absolute(i.settingsFile, 'settingsFile', platform),
    '--add-dir', absolute(i.vault, 'vault', platform),
    '--model', MODEL,
    '--effort', EFFORT,
    '--session-id', i.sessionId,
    '--append-system-prompt-file', absolute(i.roleFile, 'roleFile', platform),
  ];
}

// The pane's --settings. 2.1.355 applies it under --restricted; a file that fails validation is
// silently ignored in print mode, so main writes this exact JSON (and S80's live check confirms it).
function composerSettings() {
  return {
    permissions: {
      allow: [DISPATCH_ALLOW],
      deny: [...DENIED_TOOLS],
      denyInsteadOfPrompting: true,
    },
  };
}

function isOn(settings) {
  return !!settings && typeof settings === 'object' && settings[COMPOSER_PANE_SETTING] === true;
}

/**
 * deps:
 *   readSettings()            settings.json as main reads it (throws when it can't be read)
 *   composerApp               composer-app.js: start(), openPane(id), closePane(id), mcpConfig(input)
 *   reservePaneId()           a new pane id from main's reservation
 *   mintSessionId()           a UUID
 *   prepare()                 -> { nodePath, shimPath, settingsFile, roleFile, vault, cwd }: main
 *                             writes the settings file (composerSettings) and resolves the paths
 *   startPane({ paneId, args, env, cwd })   main's PTY start; resolves { ok } or { ok: false, reason }
 *   log(line)                 the app's error log; never receives a token
 *   now(), setTimer(fn, ms), clearTimer(h)   clock and timers (tests)
 */
function createComposerPane(deps) {
  const d = deps || {};
  for (const k of ['readSettings', 'reservePaneId', 'mintSessionId', 'prepare', 'startPane', 'log']) {
    if (typeof d[k] !== 'function') throw new TypeError(`composer-pane: ${k} is required`);
  }
  if (!d.composerApp || typeof d.composerApp.start !== 'function') throw new TypeError('composer-pane: composerApp is required');
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const setTimer = typeof d.setTimer === 'function' ? d.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof d.clearTimer === 'function' ? d.clearTimer : (h) => clearTimeout(h);
  const log = (line) => { try { d.log(line); } catch { /* status() still says it */ } };

  let state = 'off'; // 'off' | 'starting' | 'running' | 'waiting-to-restart' | 'stopped' | 'failed'
  let reason = 'the setting is off';
  let paneId = null;
  let starting = null;
  let timer = null;
  let exits = []; // times of crashes inside the window

  function fail(why) {
    state = 'failed';
    reason = why;
    log(`[composer] the Composer pane did not start: ${why}`);
    return { ok: false, reason: why };
  }

  async function launch() {
    let settings;
    try { settings = d.readSettings(); } catch (e) { return fail(`settings.json could not be read (${(e && e.message) || 'error'})`); }
    if (!isOn(settings)) { state = 'off'; reason = 'the setting is off'; return { ok: false, reason: 'off' }; }
    state = 'starting';
    const app = await d.composerApp.start();
    if (!app || app.ok !== true) return fail(`the Composer's listeners are not running (${(app && (app.reason || app.detail)) || 'no answer'})`);
    let prep;
    try { prep = await d.prepare(); } catch (e) { return fail(`its files could not be prepared (${(e && e.message) || 'error'})`); }
    const id = d.reservePaneId();
    const opened = d.composerApp.openPane(id);
    if (!opened || opened.ok !== true) return fail(`no dispatch token (${(opened && opened.reason) || 'no answer'})`);
    let args;
    try {
      const mcpConfig = JSON.stringify(d.composerApp.mcpConfig({ nodePath: prep.nodePath, shimPath: prep.shimPath }));
      args = composerLaunchArgs({ mcpConfig, settingsFile: prep.settingsFile, roleFile: prep.roleFile, vault: prep.vault, sessionId: d.mintSessionId(), platform: d.platform });
    } catch (e) {
      d.composerApp.closePane(id);
      return fail(`its start command could not be built (${(e && e.message) || 'error'})`);
    }
    let res;
    try { res = await d.startPane({ paneId: id, args, env: opened.env, cwd: prep.cwd }); } catch (e) { res = { ok: false, reason: (e && e.message) || 'error' }; }
    if (!res || res.ok !== true) {
      d.composerApp.closePane(id);
      return fail(`its pane could not start (${(res && res.reason) || 'no answer'})`);
    }
    paneId = id;
    state = 'running';
    reason = null;
    log(`[composer] the Composer pane started (${id})`);
    return { ok: true, paneId: id };
  }

  // Blue's start (or Mako opening with the setting on). A start already under way is shared.
  function start() {
    if (state === 'running') return Promise.resolve({ ok: true, paneId });
    if (starting) return starting;
    if (timer) { clearTimer(timer); timer = null; }
    exits = [];
    starting = launch().finally(() => { starting = null; });
    return starting;
  }

  // main calls this when any pane exits; only the Composer's own pane is acted on.
  function onExit(id, code) {
    if (id === null || id !== paneId) return false;
    d.composerApp.closePane(id);
    paneId = null;
    if (state === 'stopped') return true;
    const t = now();
    exits = exits.filter((x) => t - x < RESTART_WINDOW_MS);
    if (exits.length >= MAX_RESTARTS) {
      fail(`it stopped ${exits.length + 1} times in ${RESTART_WINDOW_MS / 60000} minutes (last exit code ${code}); not restarted`);
      return true;
    }
    const delay = RESTART_DELAYS_MS[exits.length];
    exits.push(t);
    state = 'waiting-to-restart';
    reason = `it exited (code ${code}); restart ${exits.length} of ${MAX_RESTARTS} in ${delay / 1000} s`;
    log(`[composer] the Composer pane ${reason}`);
    timer = setTimer(() => {
      timer = null;
      if (state !== 'waiting-to-restart') return;
      starting = launch().finally(() => { starting = null; });
    }, delay);
    return true;
  }

  // Mako is closing, or Blue turned it off: no restart, and the token is revoked.
  function stop() {
    if (timer) { clearTimer(timer); timer = null; }
    if (paneId) d.composerApp.closePane(paneId);
    const was = paneId;
    paneId = null;
    state = 'stopped';
    reason = 'stopped';
    return was;
  }

  function status() { return { state, reason, paneId, restarts: exits.length }; }

  return { start, onExit, stop, status };
}

module.exports = {
  COMPOSER_PANE_SETTING, MODEL, EFFORT, TOOLS, DISPATCH_ALLOW, DENIED_TOOLS,
  RESTART_DELAYS_MS, MAX_RESTARTS, RESTART_WINDOW_MS,
  composerLaunchArgs, composerSettings, isOn, createComposerPane,
};
