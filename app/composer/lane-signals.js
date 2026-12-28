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
//                    same pane id. Throws when it can't, so old failures never count for a new lane.
//   s.read(paneId)   feeds the lines added since the last read, in order. Call it on the watch's timer,
//                    and before the core hears a new state of that pane, so a usage stop is counted
//                    for the turn it ended and not for the next one.
//   s.forget(paneId) the pane is gone.
//
// deps: fileFor(paneId) the lane's file or null; core.onToolResult(paneId, ok) and
// core.onUsageLimit(paneId, when) (dispatch-server.js); readUsage() what the usage panel reads
// ({ ok, fiveHour, sevenDay }); onProblem(paneId, text) one plain line for Blue.
//
// The reset time isn't in the hook's payload. It comes from the usage panel's figures, by the control
// room's own rule (stall-watch.js usageResetMs: a window that is full and not yet reset). When no
// window is full, or the figures can't be read, the core still hears of the stop, without a time: it
// says so to Blue and doesn't count the turn against the worker.
//
// The worker can write to this file too. All it can reach that way is these warnings: nothing here
// starts, stops, types or allows anything.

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
  const panes = new Map(); // paneId -> { offset, told }

  const pane = (paneId) => {
    if (!panes.has(paneId)) panes.set(paneId, { offset: 0, told: new Set() });
    return panes.get(paneId);
  };
  // Once per kind and pane: a file that stays unreadable must not say so every five seconds.
  const tell = (paneId, p, kind, text) => {
    if (p.told.has(kind)) return;
    p.told.add(kind);
    d.onProblem(paneId, text);
  };
  const codeOf = (e) => (e && typeof e.code === 'string' && /^[A-Z_]{2,40}$/.test(e.code) ? e.code : 'error');

  function resetTime() {
    let usage;
    try { usage = d.readUsage(); } catch { return NaN; }
    const ms = usage && usage.ok === true ? usageResetMs(usage, now()) : null;
    return ms === null ? NaN : ms;
  }

  function start(paneId) {
    panes.delete(paneId);
    const file = d.fileFor(paneId);
    if (!isSignalFile(file)) throw new Error('lane signals: this pane has no signal file');
    try { d.fs.unlinkSync(file); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
  }

  // Returns how many lines were fed.
  function read(paneId) {
    const file = d.fileFor(paneId);
    if (!isSignalFile(file)) return 0;
    const p = pane(paneId);
    let bytes;
    try {
      const { size } = d.fs.statSync(file);
      if (size === p.offset) return 0;
      if (size > 2 * FILE_MAX_BYTES) { tell(paneId, p, 'full', 'its list of tool calls is far larger than Mako writes, so failed tries are no longer counted for this lane'); return 0; }
      bytes = d.fs.readFileSync(file);
    } catch (e) {
      if (e && e.code === 'ENOENT') return 0; // no tool call has ended yet
      tell(paneId, p, 'unreadable', `its tool calls can't be read (${codeOf(e)}), so failed tries aren't counted until they can`);
      return 0;
    }
    p.told.delete('unreadable');
    if (bytes.length < p.offset) {
      tell(paneId, p, 'shorter', 'its list of tool calls got shorter, which Mako never does; counting goes on from its start');
      p.offset = 0;
    }
    // A line still being written waits for the next read.
    const end = bytes.lastIndexOf(10) + 1;
    if (end <= p.offset) return 0;
    const lines = bytes.toString('utf8', p.offset, end).split('\n').slice(0, -1);
    p.offset = end; // before feeding: a throw from the core must not feed the same lines twice
    let fed = 0;
    for (const line of lines) {
      const event = eventOf(line);
      if (event === null) { tell(paneId, p, 'bad-line', 'its list of tool calls holds a line Mako didn\'t write; that line was skipped'); continue; }
      if (event === 'usage_stop') d.core.onUsageLimit(paneId, new Date(resetTime()));
      else d.core.onToolResult(paneId, event === 'tool_ok');
      fed += 1;
    }
    if (bytes.length >= FILE_MAX_BYTES) tell(paneId, p, 'full', 'it has made more tool calls than Mako counts, so failed tries are no longer counted for this lane');
    return fed;
  }

  return Object.freeze({ start, read, forget: (paneId) => { panes.delete(paneId); } });
}

module.exports = { laneSignalLaunch, withSignalHooks, signalFileFor, createLaneSignals };
