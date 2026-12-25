'use strict';
// Mako worker B, queue item 8 (1): the Page Reader's report folders, kept in Mako's own settings
// folder (page-reader-last.json), so a report finished before a restart can still be sent to the
// Reviewer. main.js records each folder it prepares; after a restart the hand-off takes the newest
// saved folder that really holds a report (a regular file, not a link) and lies inside the outputs
// folder, in a folder named for the Page Reader role. No picker: the renderer still names no folder.
//
// Every refusal is a bounded reason; the notices give no path (a saved path could be anything).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = 'page-reader-last.json';
const MAX_DIRS = 10;

function fileIn(userDataDir) { return path.join(userDataDir, FILE); }

// Read the saved list: { ok, dirs } or { ok: false, error } (ENOENT is an empty list).
function readSaved(userDataDir) {
  let text;
  try { text = fs.readFileSync(fileIn(userDataDir), 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, dirs: [] };
    return { ok: false, error: (e && e.code) || 'error' };
  }
  try {
    const doc = JSON.parse(text);
    if (!doc || !Array.isArray(doc.dirs) || !doc.dirs.every((d) => typeof d === 'string' && path.isAbsolute(d))) {
      return { ok: false, error: 'not a list of folders' };
    }
    return { ok: true, dirs: doc.dirs };
  } catch { return { ok: false, error: 'not valid JSON' }; }
}

// Put `dir` first in the saved list (no repeats, at most MAX_DIRS), written whole through a
// temporary file. A damaged list is replaced. Returns { ok } or { ok: false, error: <code> }.
function recordPrepared(userDataDir, dir) {
  const prev = readSaved(userDataDir);
  const dirs = [dir, ...(prev.ok ? prev.dirs : []).filter((d) => d !== dir)].slice(0, MAX_DIRS);
  const target = fileIn(userDataDir);
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ dirs }, null, 2), 'utf8');
    fs.renameSync(tmp, target);
    return { ok: true };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* the write already failed; its code is returned */ }
    return { ok: false, error: (e && e.code) || 'error' };
  }
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// The newest saved folder that holds `reportFile` and lies inside `outputsRoot`:
// { ok: true, dir, notices } or { ok: false, error, notices }. `notices` are lines for Logs.
function savedReportDir({ userDataDir, outputsRoot, reportFile, role }) {
  const notices = [];
  const saved = readSaved(userDataDir);
  if (!saved.ok) {
    notices.push(`page-report-to-reviewer: the saved Page Reader folders could not be read (${saved.error})`);
    return { ok: false, error: 'page-report-saved-unreadable', notices };
  }
  const root = fs.realpathSync.native(outputsRoot);
  let refused = 0;
  for (const dir of saved.dirs) {
    let real;
    let st;
    try {
      st = fs.lstatSync(dir);
      real = fs.realpathSync.native(dir);
    } catch (e) {
      if (e && e.code === 'ENOENT') continue; // removed since: not an error
      notices.push(`page-report-to-reviewer: a saved Page Reader folder could not be checked (${(e && e.code) || 'error'})`);
      continue;
    }
    // Inside the outputs folder: a direct child (not the folder itself), reached without a link,
    // and named for the Page Reader role, as createOutputSandbox names it.
    const inside = st.isDirectory() && !st.isSymbolicLink()
      && samePath(path.dirname(real), root)
      && path.basename(real).startsWith(`${role}-`);
    if (!inside) {
      refused++;
      notices.push('page-report-to-reviewer: a saved Page Reader folder is not inside the outputs folder, so it was not used');
      continue;
    }
    try {
      const rs = fs.lstatSync(path.join(real, reportFile));
      if (rs.isFile() && !rs.isSymbolicLink()) return { ok: true, dir: real, notices };
    } catch (e) {
      if (!(e && e.code === 'ENOENT')) notices.push(`page-report-to-reviewer: a saved Page Reader report could not be checked (${(e && e.code) || 'error'})`);
    }
  }
  return { ok: false, error: 'page-report-no-page-reader', notices, refused };
}

module.exports = { FILE, MAX_DIRS, recordPrepared, savedReportDir, readSaved };
