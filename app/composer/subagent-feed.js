'use strict';

// S80 (docs/COMPOSER-V1.md "V3" Fan-out, "V14" item 3): the way from a worker's subagents to the
// dispatch core's count of agents (lane-subagents.js). NOTHING CALLS THIS YET: main.js wires it once
// the Composer's lane launch (#917) is on main.
//
//   laneSubagentLaunch({ receiptsDir, paneId, nodePath, hookPath })  for a lane's launch:
//     .env       { MAKO_SUBAGENT_FILE: <receiptsDir>/<paneId>.subagents.jsonl }
//     .file      the same file
//     .settings  the three hooks that run subagent-hook.js
//   withSubagentHooks(settings, .settings)  the launch's one --settings with them added; every hook
//                                           already there, the receipt's Stop hook included, is kept
//
//   const f = createSubagentFeed({ fs, fileFor, isLane, core, onProblem });
//   f.start(paneId)  just before a lane's pane starts: removes a file left by an earlier run under the
//                    same pane id. Throws when it can't, or when the folder is missing.
//   f.read(paneId)   feeds the lines added since the last read, in order. Call it on the watch's timer,
//                    and for every lane just before a start_pane is handled, so the count is current.
//   f.forget(paneId) the pane is closed for good (not on `gone`: `/clear` brings a pane back).
//
// deps: fileFor(paneId) the lane's file or null; isLane(paneId) true once the core knows the pane (its
// launch has answered): until then nothing is read, since the core would drop it;
// core.onSubagent(paneId, event) (dispatch-server.js); onProblem(paneId, text) one plain line for Blue.
//
// WHEN THE FILE CAN'T BE TRUSTED (a line the hook didn't write, a file that shrank, is gone, full or
// unreadable) the core is told that the pane's report couldn't be read: that lowers no count, and the
// refusal and the card say the count is unsure. The worker runs as the same Windows user and could
// write to its own file, so this counts an honest worker's helpers; it is no wall against one that lies.

const path = require('path');
const { laneReceiptLaunch, receiptFileFor } = require('./lane-receipt');
const { readSubagentEvent } = require('./lane-subagents');
const { FILE_ENV, LINE_VERSION, EVENTS, FILE_MAX_BYTES, isSubagentFile } = require('./subagent-hook');

const HOOK_TIMEOUT_S = 5;
const UNSURE = Object.freeze({ kind: 'turn_end', running: null }); // lane-subagents.js: changes nothing but "unreadable"

function subagentFileFor(receiptsDir, paneId) {
  const receipt = receiptFileFor(receiptsDir, paneId);
  return receipt === null ? null : receipt.replace(/\.receipt\.json$/, '.subagents.jsonl');
}

function laneSubagentLaunch(input) {
  // lane-receipt.js checks the folder, the pane id and both paths, and quotes the command line.
  const command = laneReceiptLaunch(input).settings.hooks.Stop[0].hooks[0].command;
  const file = subagentFileFor(input.receiptsDir, input.paneId);
  const hooks = {};
  for (const name of EVENTS) hooks[name] = [{ hooks: [{ type: 'command', command: `${command} ${name}`, timeout: HOOK_TIMEOUT_S }] }];
  return { file, env: { [FILE_ENV]: file }, settings: { hooks } };
}

const isPlainObject = (v) => Object.prototype.toString.call(v) === '[object Object]';

function withSubagentHooks(settings, feedSettings) {
  const base = settings === undefined || settings === null ? {} : settings;
  if (!isPlainObject(base)) throw new TypeError('lane subagents: the launch settings must be a plain object');
  if (base.hooks !== undefined && !isPlainObject(base.hooks)) throw new TypeError('lane subagents: the launch settings\' hooks must be a plain object');
  const added = feedSettings && feedSettings.hooks;
  if (!added || EVENTS.some((name) => !Array.isArray(added[name]) || added[name].length !== 1)) {
    throw new TypeError('lane subagents: the subagent hook settings must hold its three hooks');
  }
  const merged = JSON.parse(JSON.stringify(base));
  merged.hooks = merged.hooks || {};
  for (const name of EVENTS) {
    const there = merged.hooks[name];
    if (there !== undefined && !Array.isArray(there)) throw new TypeError(`lane subagents: the launch settings' ${name} hooks must be a list`);
    merged.hooks[name] = [...(there || []), JSON.parse(JSON.stringify(added[name][0]))];
  }
  return merged;
}

// One line of the file -> its event, or null when it isn't one the hook writes.
function eventOf(line) {
  let o;
  try { o = JSON.parse(line); } catch { return null; }
  return isPlainObject(o) && Object.keys(o).length === 2 && o.v === LINE_VERSION ? readSubagentEvent(o.p) : null;
}

function createSubagentFeed(deps) {
  const d = deps || {};
  if (!d.fs || ['statSync', 'readFileSync', 'unlinkSync'].some((n) => typeof d.fs[n] !== 'function')) throw new TypeError('the subagent feed needs fs');
  for (const n of ['fileFor', 'isLane', 'onProblem']) if (typeof d[n] !== 'function') throw new TypeError(`the subagent feed needs ${n}`);
  if (!d.core || typeof d.core.onSubagent !== 'function') throw new TypeError('the subagent feed needs core.onSubagent');
  const panes = new Map(); // paneId -> { offset, told }, for started panes only
  const codeOf = (e) => (e && typeof e.code === 'string' && /^[A-Z_]{2,40}$/.test(e.code) ? e.code : 'error');

  // Once per kind and pane: a file that stays unreadable must not say so every five seconds.
  function tell(paneId, p, kind, text) {
    if (p.told.has(kind)) return;
    p.told.add(kind);
    d.onProblem(paneId, text);
  }
  // The core counts at once and only then looks at the panes, so the lines keep their order unawaited.
  function feed(paneId, p, event) {
    const failed = (e) => tell(paneId, p, 'core', `its helpers could not be counted (${codeOf(e)})`);
    try { Promise.resolve(d.core.onSubagent(paneId, event)).catch(failed); } catch (e) { failed(e); }
  }
  function unsure(paneId, p, kind, text) {
    feed(paneId, p, UNSURE);
    tell(paneId, p, kind, text);
  }

  function start(paneId) {
    panes.delete(paneId);
    const file = d.fileFor(paneId);
    if (!isSubagentFile(file)) throw new Error('lane subagents: this pane has no subagent file');
    d.fs.statSync(path.dirname(file)); // a missing folder: the hook could never write
    try { d.fs.unlinkSync(file); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    panes.set(paneId, { offset: 0, told: new Set() });
  }

  function missing(paneId, p, file) {
    if (p.offset > 0) {
      p.offset = 0;
      unsure(paneId, p, 'gone', 'its list of helpers was deleted, which Mako never does, so the 3-agent count may miss some');
      return;
    }
    try { d.fs.statSync(path.dirname(file)); } catch (e) {
      unsure(paneId, p, 'no-folder', `the folder for its list of helpers can't be read (${codeOf(e)}), so the 3-agent count may miss some`);
    }
  }

  // Returns how many events were taken.
  function read(paneId) {
    const p = panes.get(paneId);
    if (!p || d.isLane(paneId) !== true) return 0;
    const file = d.fileFor(paneId);
    if (!isSubagentFile(file)) return 0;
    let bytes;
    try {
      const { size } = d.fs.statSync(file);
      if (size === p.offset) return 0;
      if (size > 3 * FILE_MAX_BYTES) { unsure(paneId, p, 'huge', 'its list of helpers is far larger than Mako writes, so the 3-agent count may miss some'); return 0; }
      bytes = d.fs.readFileSync(file);
    } catch (e) {
      if (e && e.code === 'ENOENT') missing(paneId, p, file); // or simply: no turn has ended yet
      else unsure(paneId, p, 'unreadable', `its list of helpers can't be read (${codeOf(e)}), so the 3-agent count may miss some until it can`);
      return 0;
    }
    p.told.delete('unreadable');
    if (bytes.length < p.offset) {
      p.offset = 0;
      unsure(paneId, p, 'shorter', 'its list of helpers got shorter, which Mako never does, so the 3-agent count may miss some');
    }
    let taken = 0;
    // A line still being written has no end yet: it waits for the next read.
    for (let end = bytes.indexOf(10, p.offset); end !== -1; end = bytes.indexOf(10, p.offset)) {
      const event = eventOf(bytes.toString('utf8', p.offset, end));
      p.offset = end + 1;
      if (event === null) { unsure(paneId, p, 'bad-line', 'its list of helpers holds a line Mako didn\'t write; that line was skipped'); continue; }
      taken += 1;
      feed(paneId, p, event);
    }
    if (bytes.length >= FILE_MAX_BYTES) unsure(paneId, p, 'full', 'it has started more helpers than Mako keeps track of, so the 3-agent count may be wrong for this worker');
    return taken;
  }

  return Object.freeze({ start, read, forget: (paneId) => { panes.delete(paneId); } });
}

module.exports = { laneSubagentLaunch, withSubagentHooks, subagentFileFor, createSubagentFeed };
