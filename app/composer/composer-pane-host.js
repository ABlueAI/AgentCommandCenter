'use strict';

// S80 part 2c (a), second piece: main's side of the Composer pane's start, the parts
// composer-pane.js asks main for (prepare, startPane, endPane, reservePaneId), with every Electron,
// PTY and file dependency injected so a test can run it without them. main.js builds one and hands
// it to createComposerPane; nothing here decides whether the pane is on (composer-pane.js does).
//
//   prepare()     writes this start's --settings file (composer-pane.js composerSettings, with the
//                 connected-apps off switches of connector-launch.js appsOffLaunch) and a copy
//                 of the role file read at Mako's start-up, both in a fresh folder in user data,
//                 and resolves Node, Claude Code, the dispatch shim and the vault. Anything missing
//                 throws with the reason, so composer-pane.js refuses the start visibly.
//   startPane()   spawns Claude Code itself, with no shell in between (the Composer has none), in
//                 the Mako folder, with the scrubbed environment and the pane's dispatch reference
//                 (pty-env.js composerDispatch); its output goes to the window as any pane's does.
//   endPane(id)   kills a Composer pane's process tree (used when a stop came in while it started).
//                 On quit, main's one synchronous tree kill takes pids() instead.
//   replyFile()   S80 part 2c (f): the running pane's reply.json, which its own Stop hook
//                 (reply-hook.js, in its --settings) writes at the end of each turn and main's reply
//                 watch (composer-reply.js) reads into the conversation; null when no pane runs. When
//                 a pane exits, replyEnded(id, file) runs before its start folder is removed, so its
//                 last reply is still read.
//
// The role file is read once, when main starts, and each start runs from its own copy, so an edit
// to the tracked composer.md while Mako runs changes nothing until Mako restarts (as the receipt
// hook and the connected-apps guard do). The dispatch shim runs in place: it loads the MCP SDK from
// app/node_modules, so a lone copy could not run.

const path = require('path');
const { composerSettings } = require('./composer-pane');
const { appsOffLaunch } = require('../connector-launch');
const { withStopHook } = require('./lane-receipt');
const { replyHookCommand, replyHookSettings } = require('./reply-hook');

const FOLDER = 'mako-composer-pane';
const SHIM_FILE = 'dispatch-shim.js';
const REPLY_HOOK_FILE = 'reply-hook.js';
const REPLY_FILE = 'reply.json';
const ROLE_FILE = 'composer.md';
const COLS = 120;
const ROWS = 32;

/**
 * deps:
 *   fs                      node's fs (mkdirSync, writeFileSync, existsSync, rmSync)
 *   userDataDir()           Electron's userData folder
 *   composerDir             the folder holding dispatch-shim.js (app/composer)
 *   roleSource              composer.md's bytes, read at start-up (null or empty: every start refuses)
 *   roleSourceError         why it couldn't be read, for the refusal
 *   makoDir()               the folder the pane runs in (the Mako repo folder)
 *   vaultDir()              Blue's vault folder (the vaultDir setting); empty refuses the start
 *   resolveNode(), resolveClaude()   helpers.resolve: { ok, exe } or { ok: false, reason }
 *   randomHex()             a short random name for this start's folder
 *   reserveId()             a new pane id from main's counter
 *   buildEnv(dispatchEnv)   main's buildPtyEnv for this pane, with the dispatch reference
 *   spawn(exe, args, opts)  pty.spawn
 *   track(id, child)        main records the pane (ptys) and forwards its output to the window
 *   killTree(child, isAlive)  main's process-tree kill; isAlive() is false once the pane's exit
 *                           has arrived, so main's own kill after the tree kill skips a pane already gone
 *   exited(id, code)        main's onExit for this pane (composer-pane.js onExit)
 *   replyEnded(id, file)    optional: main's last read of an ended pane's reply file (composer-reply.js)
 *   log(line)               the app's error log; never receives a token or the role text
 */
function createComposerPaneHost(deps) {
  const d = deps || {};
  for (const k of ['userDataDir', 'makoDir', 'vaultDir', 'resolveNode', 'resolveClaude', 'randomHex', 'reserveId', 'buildEnv', 'spawn', 'track', 'killTree', 'exited', 'log']) {
    if (typeof d[k] !== 'function') throw new TypeError(`composer-pane-host: ${k} is required`);
  }
  if (!d.fs || typeof d.fs.writeFileSync !== 'function') throw new TypeError('composer-pane-host: fs is required');
  if (typeof d.composerDir !== 'string' || !path.isAbsolute(d.composerDir)) throw new TypeError('composer-pane-host: composerDir must be an absolute path');
  const fs = d.fs;
  const children = new Map(); // pane id -> child, for endPane
  const folders = new Map(); // pane id -> this start's folder, removed when the pane ends
  let runningReply = null; // { paneId, file } of the pane that runs now
  let lastFolder = null; // prepare() runs before the pane id exists; startPane claims it
  let claudeExe = null;
  let sweptStale = false; // start folders an earlier Mako run left (a quit, a failed start) go once

  function sweepStale() {
    if (sweptStale) return;
    sweptStale = true;
    const base = path.join(d.userDataDir(), FOLDER);
    let names = [];
    try { names = fs.readdirSync(base); } catch (e) { if (e && e.code !== 'ENOENT') d.log(`[composer] old Composer start folders could not be listed (${e.code || 'error'})`); return; }
    for (const n of names) if (/^start-[0-9a-z]+$/i.test(n)) removeFolder(path.join(base, n));
  }

  function need(res, what) {
    if (!res || res.ok !== true || typeof res.exe !== 'string' || !res.exe) {
      throw new Error(`${what} was not found (${(res && res.reason) || 'no reason'})`);
    }
    return res.exe;
  }

  function removeFolder(dir) {
    if (!dir) return;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {
      d.log(`[composer] the Composer pane's start folder could not be removed (${(e && e.code) || 'error'})`);
    }
  }

  async function prepare() {
    if (!d.roleSource || !d.roleSource.length) throw new Error(`composer.md could not be read at start-up (${d.roleSourceError || 'empty'})`);
    const vault = d.vaultDir();
    if (typeof vault !== 'string' || !vault) throw new Error('no vault folder is set (choose it in the brain tab first)');
    if (!fs.existsSync(vault)) throw new Error('the vault folder does not exist');
    const shimPath = path.join(d.composerDir, SHIM_FILE);
    if (!fs.existsSync(shimPath)) throw new Error(`${SHIM_FILE} is missing`);
    const replyHookPath = path.join(d.composerDir, REPLY_HOOK_FILE);
    if (!fs.existsSync(replyHookPath)) throw new Error(`${REPLY_HOOK_FILE} is missing`);
    const nodePath = need(d.resolveNode(), 'node');
    claudeExe = need(d.resolveClaude(), 'Claude Code');
    sweepStale();
    const dir = path.join(d.userDataDir(), FOLDER, `start-${d.randomHex()}`);
    const replyFile = path.join(dir, REPLY_FILE);
    // Throws (refusing the start) when a path can't be quoted safely in the hook's command line.
    const replyHook = replyHookSettings(replyHookCommand(nodePath, replyHookPath, replyFile));
    removeFolder(lastFolder);
    lastFolder = null;
    fs.mkdirSync(dir, { recursive: true });
    try {
      const settingsFile = path.join(dir, 'settings.json');
      const roleFile = path.join(dir, ROLE_FILE);
      // Connected apps off from the settings side too (S96, connector-launch.js): --strict-mcp-config is
      // in the start command and pty-env.js sets ENABLE_CLAUDEAI_MCP_SERVERS=false for every pane.
      fs.writeFileSync(settingsFile, `${JSON.stringify(appsOffLaunch({ settings: withStopHook(composerSettings(), replyHook) }).settings, null, 2)}\n`, { flag: 'wx' });
      fs.writeFileSync(roleFile, d.roleSource, { flag: 'wx' });
      lastFolder = dir;
      return { nodePath, shimPath, settingsFile, roleFile, replyFile, vault, cwd: d.makoDir() };
    } catch (e) {
      removeFolder(dir);
      throw e;
    }
  }

  // composer-pane.js passes { paneId, args, env (openPane's), cwd }. Answers { ok } or a reason.
  async function startPane({ paneId, args, env, cwd }) {
    if (!claudeExe) return { ok: false, reason: 'prepare did not run' };
    let child;
    try {
      child = d.spawn(claudeExe, args, { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd, env: d.buildEnv(env) });
    } catch (e) {
      return { ok: false, reason: `Claude Code did not start (${(e && (e.code || e.message)) || 'error'})` };
    }
    children.set(paneId, child);
    if (lastFolder) {
      folders.set(paneId, lastFolder);
      runningReply = { paneId, file: path.join(lastFolder, REPLY_FILE) };
      lastFolder = null;
    }
    try { d.track(paneId, child); } catch (e) { d.log(`[composer] the Composer pane's output is not shown (${(e && e.message) || 'error'})`); }
    child.onExit((ev) => {
      if (children.get(paneId) === child) children.delete(paneId);
      const folder = folders.get(paneId);
      if (runningReply && runningReply.paneId === paneId) {
        const { file } = runningReply;
        runningReply = null;
        if (typeof d.replyEnded === 'function') {
          try { d.replyEnded(paneId, file); } catch (e) { d.log(`[composer] the ended Composer pane's last reply could not be read (${(e && e.message) || 'error'})`); }
        }
      }
      removeFolder(folder);
      folders.delete(paneId);
      d.exited(paneId, ev && typeof ev.exitCode === 'number' ? ev.exitCode : null);
    });
    return { ok: true };
  }

  function endPane(paneId) {
    const child = children.get(paneId);
    if (!child) return false;
    d.killTree(child, () => children.get(paneId) === child);
    return true;
  }

  function reservePaneId() { return d.reserveId(); }

  function isComposerPane(id) { return children.has(id); }

  function replyFile() { return runningReply && children.has(runningReply.paneId) ? runningReply.file : null; }

  // For Mako's synchronous tree kill on quit.
  function pids() { return [...children.values()].map((c) => c.pid).filter((p) => Number.isInteger(p)); }

  return { prepare, startPane, endPane, reservePaneId, isComposerPane, replyFile, pids };
}

module.exports = { createComposerPaneHost, FOLDER, SHIM_FILE, ROLE_FILE, REPLY_HOOK_FILE, REPLY_FILE };
