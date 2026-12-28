'use strict';

// S80 (docs/COMPOSER-V1.md "V7"): the two feeds the lane watch waits for (lane-watch.js): a lane's
// tool calls failing five times in a row, and a usage stop with its reset time. NOTHING CALLS THIS
// YET: main.js wires it once the Composer's lane launch (#917) is on main.
//
//   laneSignalLaunch({ receiptsDir, paneId, nodePath, hookPath })  for a lane's launch:
//     .env       { MAKO_SIGNAL_FILE: <receiptsDir>/<paneId>.signals.jsonl }
//     .file      the same file
//     .settings  the three hooks that run signal-hook.js
//   withSignalHooks(settings, .settings)  the launch's one --settings with them added; every hook
//                                         already there is kept
//
//   const s = createLaneSignals({ fs, fileFor, core, readUsage, onProblem, now });
//   s.start(paneId)  just before a lane's pane starts: removes a file left by an earlier run under the
//                    same pane id. Throws when it can't, or when the folder is missing.
//   s.read(paneId)   feeds the lines added since the last read, in order. Call it on the watch's timer,
//                    and before the core hears a new state of that pane, so a usage stop is counted
//                    for the turn it ended and not for the next one. A pane that wasn't started, or was
//                    forgotten, is never read.
//   s.forget(paneId) the pane is gone.
//
// deps: fileFor(paneId) the lane's file or null; core.onToolResult(paneId, ok) and
// core.onUsageLimit(paneId, when) (dispatch-server.js); readUsage() what the usage panel reads
// ({ ok, reason, fiveHour, sevenDay }); onProblem(paneId, text) one plain line for Blue.
//
// A USAGE STOP counts only when the usage panel's own figures agree: a window that is full and not yet
// reset (stall-watch.js usageResetMs, the control room's rule), which also gives the time, since the
// hook's payload has none. The core then doesn't charge the turn to the worker. The worker can write to
// this file, so its word alone must never do that: with no full window Blue is told a rate limit
// stopped the turn and why no time is known, and the stop waits: every later read looks at the figures
// again, until they agree or the worker's next tool call shows that it went on.

const path = require('path');
const { laneReceiptLaunch, receiptFileFor } = require('./lane-receipt');
const { FILE_ENV, LINE_VERSION, EVENTS, FILE_MAX_BYTES, isSignalFile } = require('./signal-hook');
const { usageResetMs } = require('../renderer/stall-watch');

const HOOKS = Object.freeze({
  PostToolUse: { event: 'tool_ok' },
  PostToolUseFailure: { event: 'tool_failed' },
  StopFailure: { event: 'usage_stop', matcher: 'rate_limit' },
});
const HOOK_TIMEOUT_S = 5;

function signalFileFor(receiptsDir, paneId) {
  const receipt = receiptFileFor(receiptsDir, paneId);
  return receipt === null ? null : receipt.replace(/\.receipt\.json$/, '.signals.jsonl');
}

function laneSignalLaunch(input) {
  // lane-receipt.js checks the folder, the pane id and both paths, and quotes the command line.
  const r = laneReceiptLaunch(input);
  const command = r.settings.hooks.Stop[0].hooks[0].command;
  const file = signalFileFor(input.receiptsDir, input.paneId);
  const hooks = {};
  for (const [name, h] of Object.entries(HOOKS)) {
    hooks[name] = [{ ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [{ type: 'command', command: `${command} ${h.event}`, timeout: HOOK_TIMEOUT_S }] }];
  }
  return { file, env: { [FILE_ENV]: file }, settings: { hooks } };
}

const isPlainObject = (v) => Object.prototype.toString.call(v) === '[object Object]';

function withSignalHooks(settings, signalSettings) {
  const base = settings === undefined || settings === null ? {} : settings;
  if (!isPlainObject(base)) throw new TypeError('lane signals: the launch settings must be a plain object');
  if (base.hooks !== undefined && !isPlainObject(base.hooks)) throw new TypeError('lane signals: the launch settings\' hooks must be a plain object');
  const added = signalSettings && signalSettings.hooks;
  if (!added || Object.keys(HOOKS).some((name) => !Array.isArray(added[name]) || added[name].length !== 1)) {
    throw new TypeError('lane signals: the signal hook settings must hold its three hooks');
  }
  const merged = JSON.parse(JSON.stringify(base));
  merged.hooks = merged.hooks || {};
  for (const name of Object.keys(HOOKS)) {
    const there = merged.hooks[name];
    if (there !== undefined && !Array.isArray(there)) throw new TypeError(`lane signals: the launch settings' ${name} hooks must be a list`);
    merged.hooks[name] = [...(there || []), JSON.parse(JSON.stringify(added[name][0]))];
  }
  return merged;
}

// One line of the file -> its event, or null when it isn't one the hook writes.
function eventOf(line) {
  let o;
  try { o = JSON.parse(line); } catch { return null; }
  return isPlainObject(o) && Object.keys(o).length === 2 && o.v === LINE_VERSION && EVENTS.includes(o.e) ? o.e : null;
}

function createLaneSignals(deps) {
  const d = deps || {};
  if (!d.fs || ['statSync', 'readFileSync', 'unlinkSync'].some((n) => typeof d.fs[n] !== 'function')) throw new TypeError('lane signals need fs');
  for (const n of ['fileFor', 'readUsage', 'onProblem']) if (typeof d[n] !== 'function') throw new TypeError(`lane signals need ${n}`);
  for (const n of ['onToolResult', 'onUsageLimit']) if (!d.core || typeof d.core[n] !== 'function') throw new TypeError(`lane signals need core.${n}`);
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const panes = new Map(); // paneId -> { offset, told, waiting }, for started panes only

  // Once per kind and pane: a file that stays unreadable must not say so every five seconds.
  const tell = (paneId, p, kind, text) => {
    if (p.told.has(kind)) return;
    p.told.add(kind);
    d.onProblem(paneId, text);
  };
  const codeOf = (e) => (e && typeof e.code === 'string' && /^[A-Z_]{2,40}$/.test(e.code) ? e.code : 'error');

  // { ms } or { why }, never a guess.
  function resetTime() {
    let usage;
    try { usage = d.readUsage(); } catch (e) { return { why: `the usage figures can't be read (${codeOf(e)})` }; }
    if (!usage || usage.ok !== true) {
      const reason = usage && typeof usage.reason === 'string' && /^[a-z][a-z0-9-]{0,60}$/.test(usage.reason) ? usage.reason : 'no answer';
      return { why: `the usage figures can't be read (${reason})` };
    }
    if (!usage.fiveHour && !usage.sevenDay) return { why: 'Mako has no usage figures yet' };
    const ms = usageResetMs(usage, now());
    return ms === null ? { why: 'the usage panel shows no full limit' } : { ms };
  }

  function usageStop(paneId, p) {
    const r = resetTime();
    p.waiting = r.ms === undefined;
    if (!p.waiting) d.core.onUsageLimit(paneId, new Date(r.ms));
    else tell(paneId, p, 'no-reset', `a rate limit stopped its turn, and when it ends is not known: ${r.why}`);
  }

  function start(paneId) {
    panes.delete(paneId);
    const file = d.fileFor(paneId);
    if (!isSignalFile(file)) throw new Error('lane signals: this pane has no signal file');
    d.fs.statSync(path.dirname(file)); // a missing folder: the hook could never write
    try { d.fs.unlinkSync(file); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    panes.set(paneId, { offset: 0, told: new Set(), waiting: false });
  }

  function missing(paneId, p, file) {
    if (p.offset > 0) {
      p.offset = 0;
      tell(paneId, p, 'gone', 'its list of tool calls was deleted, which Mako never does; counting starts again with the next call');
      return;
    }
    try { d.fs.statSync(path.dirname(file)); } catch (e) {
      tell(paneId, p, 'no-folder', `the folder for its tool calls can't be read (${codeOf(e)}), so failed tries and usage stops go unnoticed`);
    }
  }

  // Returns how many lines were taken.
  function read(paneId) {
    const p = panes.get(paneId);
    if (!p) return 0;
    const taken = readLines(paneId, p);
    if (p.waiting && taken === 0) usageStop(paneId, p); // nothing new from the worker: ask the figures again
    return taken;
  }

  function readLines(paneId, p) {
    const file = d.fileFor(paneId);
    if (!isSignalFile(file)) return 0;
    let bytes;
    try {
      const { size } = d.fs.statSync(file);
      if (size === p.offset) return 0;
      if (size > 3 * FILE_MAX_BYTES) { tell(paneId, p, 'huge', 'its list of tool calls is far larger than Mako writes, so failed tries and usage stops go unnoticed for this lane'); return 0; }
      bytes = d.fs.readFileSync(file);
    } catch (e) {
      if (e && e.code === 'ENOENT') missing(paneId, p, file); // or simply: no tool call has ended yet
      else tell(paneId, p, 'unreadable', `its tool calls can't be read (${codeOf(e)}), so failed tries and usage stops go unnoticed until they can`);
      return 0;
    }
    p.told.delete('unreadable');
    if (bytes.length < p.offset) {
      tell(paneId, p, 'shorter', 'its list of tool calls got shorter, which Mako never does; counting goes on from its start');
      p.offset = 0;
    }
    if (bytes.length >= FILE_MAX_BYTES) tell(paneId, p, 'full', 'it has made more tool calls than Mako counts, so failed tries are no longer counted for this lane');
    let taken = 0;
    let stopped = false;
    // A line still being written has no end yet: it waits for the next read.
    for (let end = bytes.indexOf(10, p.offset); end !== -1; end = bytes.indexOf(10, p.offset)) {
      const event = eventOf(bytes.toString('utf8', p.offset, end));
      p.offset = end + 1; // before feeding: a line whose feed throws is not fed again, and the next ones are
      if (event === null) { tell(paneId, p, 'bad-line', 'its list of tool calls holds a line Mako didn\'t write; that line was skipped'); continue; }
      taken += 1;
      if (event === 'usage_stop') {
        if (!stopped) { stopped = true; usageStop(paneId, p); } // the figures are read once a read
        continue;
      }
      p.waiting = false;
      if (event === 'tool_ok') p.told.delete('no-reset'); // it works again: a later stop is news
      d.core.onToolResult(paneId, event === 'tool_ok');
    }
    return taken;
  }

  return Object.freeze({ start, read, forget: (paneId) => { panes.delete(paneId); } });
}

module.exports = { laneSignalLaunch, withSignalHooks, signalFileFor, createLaneSignals };
