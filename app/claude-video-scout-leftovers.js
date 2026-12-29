'use strict';
// Worker B item 8 (2): a crash during a Claude Video Scout run (Mako killed, the PC off) skips the
// run's own `removeDir`, so its temporary folder, the downloaded video included, stays in the temp
// directory. At start-up Mako removes such folders: only names that start `mako-claude-video-`
// (the prefix `analyzeVideo` gives `fs.mkdtemp`), only real folders (never a link or a junction,
// which lstat reports as a symbolic link), only ones last changed more than a day ago, and never one
// a run of this Mako is using. It says how many went and names any that couldn't.

const fs = require('fs/promises');
const os = require('os');
const path = require('path');

const PREFIX = 'mako-claude-video-';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function reasonOf(err) {
  return (err && typeof err.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(err.code)) ? err.code : 'unknown error';
}

// Returns { removed, failed: [{ name, reason }], skipped: { young, notFolder, inUse }, error? }.
// A temp directory that can't be listed is `error`, never an empty result.
async function sweepClaudeVideoLeftovers({
  tempRoot = os.tmpdir(), now = Date.now(), inUse = new Set(), maxAgeMs = MAX_AGE_MS,
  removeDir = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
} = {}) {
  const result = { removed: 0, failed: [], skipped: { young: 0, notFolder: 0, inUse: 0 } };
  let names;
  try { names = await fs.readdir(tempRoot); }
  catch (err) { result.error = reasonOf(err); return result; }
  const used = new Set([...inUse].map((d) => path.resolve(d)));
  for (const name of names) {
    if (!name.startsWith(PREFIX)) continue;
    const dir = path.join(tempRoot, name);
    let st;
    try { st = await fs.lstat(dir); }
    catch (err) {
      if (err.code === 'ENOENT') continue;   // gone meanwhile: nothing left to remove
      result.failed.push({ name, reason: reasonOf(err) });
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) { result.skipped.notFolder++; continue; }
    if (used.has(path.resolve(dir))) { result.skipped.inUse++; continue; }
    if (!(now - st.mtimeMs > maxAgeMs)) { result.skipped.young++; continue; }
    try {
      await removeDir(dir);
      result.removed++;
    } catch (err) {
      result.failed.push({ name, reason: reasonOf(err) });
    }
  }
  return result;
}

// The lines for Mako's Logs, each with its kind: nothing when nothing was found to remove.
function leftoverLogLines(result) {
  const lines = [];
  if (result.error) {
    lines.push({ kind: 'error', line: `[claude-video-scout] the temp folder could not be read for leftover Claude Video Scout folders (${result.error}); none were removed` });
    return lines;
  }
  if (result.removed) {
    lines.push({ kind: 'routine', line: `[claude-video-scout] removed ${result.removed} leftover Claude Video Scout folder${result.removed === 1 ? '' : 's'} (older than a day) from the temp folder` });
  }
  for (const f of result.failed) {
    lines.push({ kind: 'error', line: `[claude-video-scout] the leftover folder ${f.name} in the temp folder could not be removed (${f.reason}); delete it by hand` });
  }
  return lines;
}

module.exports = { sweepClaudeVideoLeftovers, leftoverLogLines, PREFIX, MAX_AGE_MS };
