'use strict';
// Issue #571: what was still alive when a Mako copy did not close in time.
//
// cut-checks.js gives a copy CLOSE_TIMEOUT_MS to close, then kills it and fails "<instance> copy
// closed cleanly". Before this, that failure said only "close timed out; killed it", so a one-off
// timeout (PR #569's run with two stub Claude panes open) left nothing to find its cause from. This
// module describes the stuck copy BEFORE it is killed: its process tree (pids and names, so a pane's
// shell, conpty host or stub `claude` still running shows by name), the windows Playwright still
// knows, and the last lines main wrote (Mako's tlog, which includes the shutdown tree-kill's own
// `[process-tree]` result). Reading it never throws: a part that can't be read says why instead.

const { execFileSync } = require('child_process');

const PROCESS_LIST_TIMEOUT_MS = 10000;
const MAX_TAIL_LINES = 20;
const MAX_LINE_CHARS = 200;
const MAX_PROCESSES = 40;

// Windows: every process as "<pid> <parent pid> <name>". Elsewhere: ps in the same shape.
function processListCommand(platform) {
  if (platform === 'win32') {
    return {
      file: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'],
    };
  }
  return { file: 'ps', args: ['-A', '-o', 'pid=,ppid=,comm='] };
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

function liveTree(pid, opts) {
  if (!Number.isInteger(pid) || pid <= 0) return { error: 'no process id' };
  const o = opts || {};
  const cmd = processListCommand(o.platform || process.platform);
  try {
    const text = (o.exec || execFileSync)(cmd.file, cmd.args, { encoding: 'utf8', timeout: PROCESS_LIST_TIMEOUT_MS, windowsHide: true });
    return { tree: descendants(parseProcessRows(text), pid) };
  } catch (e) {
    return { error: oneLine((e && e.message) || e) };
  }
}

/**
 * describeStuckClose({ pid, windowUrls, mainOut, platform, exec }) -> { summary, lines }
 *
 * `summary` is one short line for the failed check's detail; `lines` is the full report for the log.
 */
function describeStuckClose(input) {
  const i = input || {};
  const lines = [];
  const live = liveTree(i.pid, { platform: i.platform, exec: i.exec });
  let summary;
  if (live.error) {
    lines.push(`process tree under ${i.pid}: unavailable (${live.error})`);
    summary = `process tree unavailable (${live.error})`;
  } else if (!live.tree.length) {
    lines.push(`process tree under ${i.pid}: nothing alive`);
    summary = 'no process left alive';
  } else {
    const shown = live.tree.slice(0, MAX_PROCESSES);
    lines.push(`process tree under ${i.pid}: ${live.tree.length} alive`);
    for (const r of shown) lines.push(`  ${r.pid} (parent ${r.ppid}) ${oneLine(r.name)}`);
    if (live.tree.length > shown.length) lines.push(`  ... and ${live.tree.length - shown.length} more`);
    const names = [...new Set(live.tree.map((r) => oneLine(r.name)))];
    summary = `${live.tree.length} process(es) alive: ${names.join(', ')}`;
  }
  const urls = Array.isArray(i.windowUrls) ? i.windowUrls : null;
  if (urls === null) lines.push('windows: unavailable');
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
  describeStuckClose, descendants, parseProcessRows, processListCommand,
  MAX_PROCESSES, MAX_TAIL_LINES, MAX_LINE_CHARS, PROCESS_LIST_TIMEOUT_MS,
};
