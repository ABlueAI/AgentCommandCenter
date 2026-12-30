'use strict';
// Issue #571: what was still alive when a Mako copy did not close in time.
//
// cut-checks.js gives a copy CLOSE_TIMEOUT_MS to close, then kills it and fails "<instance> copy
// closed cleanly". Before this, that failure said only "close timed out; killed it", so a one-off
// timeout (PR #569's run with two stub Claude panes open) left nothing to find its cause from. This
// module describes the stuck copy BEFORE it is killed: its process tree (pids and names, so a pane's
// shell, conpty host or stub `claude` still running shows by name), the windows Playwright still
// knows, and the last lines main wrote (Mako's tlog, which includes the shutdown tree-kill's own
// `[process-tree]` result on Windows when panes were open and shutdown reached the tree-kill).
// Reading it never throws: a part that can't be read says why instead.
//
// The listing goes through Mako's shared process boundary (helper-programs.js: an absolute path, no
// shell), as cut-checks.js's other helper programs do, never a bare name looked up on PATH.

const fs = require('fs');
const helperPrograms = require('../helper-programs.js');

const PROCESS_LIST_TIMEOUT_MS = 10000;
const MAX_TAIL_LINES = 20;
const MAX_LINE_CHARS = 200;
const MAX_PROCESSES = 40;
const MAX_SUMMARY_NAMES = 10;

const PS_PATHS = ['/bin/ps', '/usr/bin/ps'];

// Windows: every process as "<pid> <parent pid> <name>", from System32's PowerShell as the boundary
// resolves it. Elsewhere: ps, by absolute path, in the same shape. Throws a coded refusal when the
// program isn't there (the caller reports it).
function processListCommand(platform, deps) {
  const d = deps || {};
  if (platform === 'win32') {
    return {
      file: (d.helpers || helperPrograms).path('powershell'),
      args: ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'],
    };
  }
  const exists = d.exists || fs.existsSync;
  const file = PS_PATHS.find((p) => exists(p));
  if (!file) throw Object.assign(new Error('ps-not-found'), { code: 'ps-not-found' });
  return { file, args: ['-A', '-o', 'pid=,ppid=,comm='] };
}

// "<pid> <ppid> <name...>" lines into rows; lines that don't parse are skipped.
function parseProcessRows(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), name: m[3] });
  }
  return rows;
}

// The root and everything under it, root first, breadth first. A pid seen twice (a cycle, or pid
// reuse in the listing) is taken once.
function descendants(rows, rootPid) {
  const byParent = new Map();
  for (const r of rows) {
    if (!byParent.has(r.ppid)) byParent.set(r.ppid, []);
    byParent.get(r.ppid).push(r);
  }
  const root = rows.find((r) => r.pid === rootPid);
  const out = [];
  const seen = new Set();
  const queue = root ? [root] : (byParent.get(rootPid) || []).slice();
  while (queue.length) {
    const r = queue.shift();
    if (seen.has(r.pid)) continue;
    seen.add(r.pid);
    out.push(r);
    for (const c of byParent.get(r.pid) || []) if (r.pid !== c.pid) queue.push(c);
  }
  return out;
}

function oneLine(value) {
  return String(value === undefined || value === null ? '' : value).split(/\r?\n/)[0].slice(0, MAX_LINE_CHARS);
}

// Why the listing failed, in a few words: a spawn error's code (ETIMEDOUT, ENOENT), else the exit
// status or signal and the first stderr line. execFileSync's own message starts with the whole command
// line, which says nothing about the cause.
function listingFailure(e) {
  if (!e || typeof e !== 'object') return oneLine(e);
  const stderr = String(e.stderr || '').split(/\r?\n/).find((l) => l.trim()) || '';
  if (typeof e.code === 'string') return oneLine(e.code + (stderr ? ': ' + stderr : ''));
  const how = e.signal ? `signal ${e.signal}` : (Number.isInteger(e.status) ? `exit ${e.status}` : '');
  if (how) return oneLine(how + (stderr ? ': ' + stderr.trim() : ''));
  return oneLine(e.message || e);
}

function liveTree(pid, opts) {
  if (!Number.isInteger(pid) || pid <= 0) return { error: 'no process id' };
  const o = opts || {};
  const helpers = o.helpers || helperPrograms;
  let cmd;
  try {
    cmd = processListCommand(o.platform || process.platform, { helpers, exists: o.exists });
  } catch (e) {
    return { error: listingFailure(e) };
  }
  try {
    const text = (o.exec || helpers.execFileSync)(cmd.file, cmd.args, { encoding: 'utf8', timeout: PROCESS_LIST_TIMEOUT_MS, windowsHide: true });
    return { tree: descendants(parseProcessRows(text), pid) };
  } catch (e) {
    // A listing that exited non-zero may still have printed every process (PowerShell exits 1 after
    // a non-terminating error on one process): use what it printed, and say how it exited.
    // Only when what it printed still holds the stuck tree: a cut-off listing that misses it must say
    // the listing failed, never "nothing alive".
    const tree = descendants(parseProcessRows(e && e.stdout), pid);
    if (tree.length) return { tree, note: `listing ${listingFailure(e)}` };
    return { error: listingFailure(e) };
  }
}

/**
 * describeStuckClose({ pid, windowUrls, windowsError, mainOut, platform, exec, helpers, exists })
 *   -> { summary, lines }   (platform, exec, helpers and exists are for tests)
 *
 * `summary` is one short line for the failed check's detail; `lines` is the full report for the log.
 */
function describeStuckClose(input) {
  const i = input || {};
  const lines = [];
  const live = liveTree(i.pid, { platform: i.platform, exec: i.exec, helpers: i.helpers, exists: i.exists });
  let summary;
  if (live.error) {
    lines.push(`process tree under ${i.pid}: unavailable (${live.error})`);
    summary = `process tree unavailable (${live.error})`;
  } else if (!live.tree.length) {
    lines.push(`process tree under ${i.pid}: nothing alive`);
    summary = 'no process left alive';
  } else {
    const shown = live.tree.slice(0, MAX_PROCESSES);
    lines.push(`process tree under ${i.pid}: ${live.tree.length} alive${live.note ? ` (${live.note})` : ''}`);
    for (const r of shown) lines.push(`  ${r.pid} (parent ${r.ppid}) ${oneLine(r.name)}`);
    if (live.tree.length > shown.length) lines.push(`  ... and ${live.tree.length - shown.length} more`);
    const names = [...new Set(live.tree.map((r) => oneLine(r.name)))];
    const more = names.length > MAX_SUMMARY_NAMES ? ` +${names.length - MAX_SUMMARY_NAMES} more` : '';
    summary = `${live.tree.length} process(es) alive: ${names.slice(0, MAX_SUMMARY_NAMES).join(', ')}${more}`;
  }
  const urls = Array.isArray(i.windowUrls) ? i.windowUrls : null;
  if (urls === null) lines.push(`windows: unavailable${i.windowsError ? ` (${oneLine(i.windowsError)})` : ''}`);
  else {
    lines.push(`windows: ${urls.length} open`);
    for (const u of urls) lines.push(`  ${oneLine(u)}`);
  }
  const tail = String(i.mainOut || '').split(/\r?\n/).filter((l) => l.trim()).slice(-MAX_TAIL_LINES);
  lines.push(`main's last ${tail.length} log line(s):`);
  for (const l of tail) lines.push(`  ${oneLine(l)}`);
  return { summary, lines };
}

module.exports = {
  describeStuckClose, descendants, listingFailure, parseProcessRows, processListCommand, PS_PATHS,
  MAX_PROCESSES, MAX_SUMMARY_NAMES, MAX_TAIL_LINES, MAX_LINE_CHARS, PROCESS_LIST_TIMEOUT_MS,
};
