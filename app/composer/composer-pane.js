'use strict';

// S80 part 2c (a): the Composer pane's start, main's side, with every dependency injected so it can
// be tested without Electron, a PTY or a real Claude Code.
//
//   COMPOSER_PANE_SETTING          the one settings.json key that turns it on; off unless it is
//                                  exactly `true`. It is not one of main.js's SETTING_KEYS, so the
//                                  window can't save it. Any program or agent pane running as Blue
//                                  can still edit settings.json: it is an off switch, not a lock
//   composerLaunchArgs(input)      the locked start command (docs/COMPOSER-CONTRACTS.md "The Composer
//                                  pane's launch flags (S80)", each flag checked on 2.1.355,
//                                  --agents on 2.1.358)
//   composerSettings()             what its --settings file holds: the deny rules and the allow
//                                  rule the dispatch tools need
//   createComposerPane(deps)       start(), onExit(paneId, code), stop(), status(): starts the one
//                                  Composer pane and starts it again after a crash, at most
//                                  MAX_RESTARTS times in RESTART_WINDOW_MS, then stops and says so.
//                                  Pause all holds a start and a restart (V10: "Mako starts nothing
//                                  new"); resumed() starts the held pane after Blue's Resume all
//
// Each start is a fresh pane id, a fresh dispatch token (composer-wiring.js openPane) and a fresh
// session id; the role file's <on_start> makes the Composer read the vault and STATUS.md again, so
// nothing is lost that the vault holds. An exit revokes the pane's token at once (closePane). This
// module spawns nothing itself: `startPane` is main's, and it kills nothing.

const path = require('path');
const { PHRASE_DENY_RULES } = require('./safe-phrase');
const { AGENT_DENY_RULES, triageAgents } = require('./triage-helper');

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
    '--agents', triageAgents(MODEL),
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
      // The safe-phrase hash file, as on every Claude pane (safe-phrase.js).
      // AGENT_DENY_RULES: no subagent but the triage helper, and only as it is defined.
      deny: [...DENIED_TOOLS, ...AGENT_DENY_RULES, ...PHRASE_DENY_RULES],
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
 *   endPane(paneId)           main's end of a pane that started while stop() ran (optional; without
 *                             it that pane's token is still revoked and Logs say so)
 *   isPaused()                Pause all is on (pause-link.js); a throw or any answer but false holds the start
 *   log(line)                 the app's error log; never receives a token
 *   info(line)                optional: the app's ordinary log, for the "started" line
 *   now(), setTimer(fn, ms), clearTimer(h)   clock and timers (tests)
 */
function createComposerPane(deps) {
  const d = deps || {};
  for (const k of ['readSettings', 'reservePaneId', 'mintSessionId', 'prepare', 'startPane', 'isPaused', 'log']) {
    if (typeof d[k] !== 'function') throw new TypeError(`composer-pane: ${k} is required`);
  }
  if (!d.composerApp || typeof d.composerApp.start !== 'function') throw new TypeError('composer-pane: composerApp is required');
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const setTimer = typeof d.setTimer === 'function' ? d.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof d.clearTimer === 'function' ? d.clearTimer : (h) => clearTimeout(h);
  const log = (line) => { try { d.log(line); } catch { /* status() still says it */ } };
  const info = (line) => { try { (typeof d.info === 'function' ? d.info : () => {})(line); } catch { /* routine line only */ } };
  const errText = (e) => (e && e.message) || String(e || 'error');
  const closeQuietly = (id) => { try { d.composerApp.closePane(id); } catch (e) { log(`[composer] the Composer pane's token could not be revoked (${errText(e)})`); } };

  let state = 'off'; // 'off' | 'starting' | 'running' | 'waiting-to-restart' | 'paused' | 'stopped' | 'failed'
  let reason = 'the setting is off';
  let paneId = null;
  let starting = null;
  let timer = null;
  let exits = []; // times of crashes inside the window
  let pendingId = null; // the id startPane is starting
  let earlyExit = null; // its exit, when main reports it before startPane resolves
  let generation = 0; // bumped by stop(): a start under way when it changes gives up

  function fail(why) {
    state = 'failed';
    reason = why;
    log(`[composer] the Composer pane did not start: ${why}`);
    return { ok: false, reason: why };
  }

  // A stop() that came in while this start waited: revoke what it made and say so. A pane it
  // already started is handed back to main to end (`endPane`), never left running.
  function stopped(gen, id, started) {
    if (gen === generation) return null;
    if (id) closeQuietly(id);
    if (started && typeof d.endPane === 'function') {
      try { d.endPane(id); } catch (e) { log(`[composer] a Composer pane started during a stop could not be ended (${(e && e.message) || 'error'})`); }
    } else if (started) {
      log(`[composer] a Composer pane started during a stop; its token is revoked but main has no endPane`);
    }
    return { ok: false, reason: 'stopped' };
  }

  // Pause all holds a start: read before anything is made and again after the waits, since Blue may
  // press it meanwhile. A pause that can't be read holds it too.
  function heldByPause() {
    let why = null;
    try {
      const paused = d.isPaused();
      if (paused === false) return null;
      if (paused !== true) why = 'no answer';
    } catch (e) { why = errText(e); }
    state = 'paused';
    reason = `${why ? `Pause all could not be read (${why})` : 'Pause all is on'}; it starts at Resume all`;
    (why ? log : info)(`[composer] the Composer pane was not started: ${reason}`);
    return { ok: false, reason: 'paused' };
  }

  async function launch() {
    const gen = generation;
    let id = null;
    try {
      let settings;
      try { settings = d.readSettings(); } catch (e) { return fail(`settings.json could not be read (${errText(e)})`); }
      if (!isOn(settings)) { state = 'off'; reason = 'the setting is off'; return { ok: false, reason: 'off' }; }
      const p1 = heldByPause(); if (p1) return p1;
      state = 'starting';
      const app = await d.composerApp.start();
      const s1 = stopped(gen, null, false); if (s1) return s1;
      if (!app || app.ok !== true) return fail(`the Composer's listeners are not running (${(app && (app.reason || app.detail)) || 'no answer'})`);
      let prep;
      try { prep = await d.prepare(); } catch (e) { return fail(`its files could not be prepared (${errText(e)})`); }
      const s2 = stopped(gen, null, false); if (s2) return s2;
      const p2 = heldByPause(); if (p2) return p2;
      const newId = d.reservePaneId();
      const opened = d.composerApp.openPane(newId);
      if (!opened || opened.ok !== true) {
        return fail(`no dispatch token (${(opened && [opened.reason, opened.detail].filter(Boolean).join(': ')) || 'no answer'})`);
      }
      id = newId;
      let args;
      try {
        const mcpConfig = JSON.stringify(d.composerApp.mcpConfig({ nodePath: prep.nodePath, shimPath: prep.shimPath }));
        args = composerLaunchArgs({ mcpConfig, settingsFile: prep.settingsFile, roleFile: prep.roleFile, vault: prep.vault, sessionId: d.mintSessionId(), platform: d.platform });
      } catch (e) {
        closeQuietly(id);
        return fail(`its start command could not be built (${errText(e)})`);
      }
      // An exit main reports before startPane resolves is matched against this id (onExit).
      pendingId = id;
      earlyExit = null;
      let res;
      try { res = await d.startPane({ paneId: id, args, env: opened.env, cwd: prep.cwd }); } catch (e) { res = { ok: false, reason: errText(e) }; }
      pendingId = null;
      const s3 = stopped(gen, id, !!(res && res.ok === true) && !earlyExit); if (s3) return s3;
      if (!res || res.ok !== true) {
        closeQuietly(id);
        return fail(`its pane could not start (${(res && res.reason) || 'no answer'})`);
      }
      paneId = id;
      state = 'running';
      reason = null;
      info(`[composer] the Composer pane started (${id})`);
      if (earlyExit) { const code = earlyExit.code; earlyExit = null; onExit(id, code); return { ok: false, reason: `it exited as it started (code ${code})` }; }
      return { ok: true, paneId: id };
    } catch (e) {
      // A dependency that threw where it should answer: refused visibly, and its token revoked.
      pendingId = null;
      if (id) closeQuietly(id);
      return fail(`the start failed (${errText(e)})`);
    }
  }

  function runLaunch() {
    starting = launch()
      .catch((e) => fail(`the start failed (${errText(e)})`))
      .finally(() => { starting = null; });
    return starting;
  }

  // Blue's start (or Mako opening with the setting on). A start already under way is shared.
  function start() {
    if (state === 'running') return Promise.resolve({ ok: true, paneId });
    if (starting) return starting;
    if (timer) { clearTimer(timer); timer = null; }
    exits = [];
    return runLaunch();
  }

  // Blue's Resume all: a pane Pause all held starts now; its earlier crashes still count.
  function resumed() {
    if (starting) return starting.then(() => (state === 'paused' ? runLaunch() : null));
    return Promise.resolve(state === 'paused' ? runLaunch() : null);
  }

  // main calls this when any pane exits; only the Composer's own pane is acted on.
  function onExit(id, code) {
    if (id !== null && id === pendingId) { earlyExit = { code }; closeQuietly(id); return true; }
    if (id === null || id !== paneId) return false;
    closeQuietly(id);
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
      runLaunch();
    }, delay);
    return true;
  }

  // Mako is closing, or Blue turned it off: no restart, and the token is revoked.
  function stop() {
    generation += 1;
    if (timer) { clearTimer(timer); timer = null; }
    if (paneId) closeQuietly(paneId);
    const was = paneId;
    paneId = null;
    state = 'stopped';
    reason = 'stopped';
    return was;
  }

  function status() { return { state, reason, paneId, restarts: exits.length }; }

  return { start, resumed, onExit, stop, status };
}

module.exports = {
  COMPOSER_PANE_SETTING, MODEL, EFFORT, TOOLS, DISPATCH_ALLOW, DENIED_TOOLS,
  RESTART_DELAYS_MS, MAX_RESTARTS, RESTART_WINDOW_MS,
  composerLaunchArgs, composerSettings, isOn, createComposerPane,
};
