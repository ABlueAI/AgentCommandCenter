'use strict';
// Mako's settings.json, read and written whole (queue item 3, from Mako main's read of main 60eff540).
//
// Both of main's saves (save-settings and the vault folder choice) used to write settings.json in
// place. A crash, a power cut or a full disk partway through left it empty, zero-filled or cut
// short, and start-up refuses such a file, so Mako didn't start. Every save now goes through
// writeSettingsFile: the text is written to a temporary file beside it, flushed to disk and closed,
// then renamed over settings.json, so the old file stays whole until the new one is complete
// (the same steps saveSecure in main.js takes for secure.json). A first save, when no settings.json
// exists, links the finished file into place instead, which fails if another save made one
// meanwhile, so it never replaces a file it didn't read. On a drive with no hard links the first
// file is created directly ('wx', flushed), and Logs says so.
//
// Every refusal names the file's folder, so Blue knows where to look.
//
// On Windows a virus scanner or indexer that briefly holds settings.json fails the rename with
// EPERM, EACCES or EBUSY (worker A item 3i (1), after #937). Those codes, and only those, are tried
// again after a short wait, as app/agent-records.js does since #945: four tries, 170 ms at most,
// then the refusal carries the last code.

const path = require('path');
const crypto = require('crypto');

const RENAME_RETRY_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_WAITS_MS = Object.freeze([20, 50, 100]);
// The save is synchronous (main's save-settings calls it inline), so the wait blocks for its few ms.
function defaultSleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function where(file) { return `settings.json in ${path.dirname(file)}`; }

const why = (step, error) => ` (${step}: ${(error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(error.code)) ? error.code : 'error'})`;
const MESSAGES = Object.freeze({
  read: (file) => `Cannot read ${where(file)}. Restore access to the file and try again.`,
  invalid: (file) => `Invalid ${where(file)}. Recover the file and try again.`,
  // step: the save's step that failed (open, write, flush, close, rename, create); error: its error, whose
  // code (EBUSY, ENOSPC, EPERM...) tells a passing lock from a full disk or a refused link.
  save: (file, step, error) => `Cannot save ${where(file)}${step ? why(step, error) : ''}. Check access to the file and try again.`,
  appeared: (file) => `Cannot save ${where(file)}: another save made the file at the same moment. Try again.`,
});

// Returns the parsed settings, or null when the file is missing (first run). Throws err(message)
// for a file that can't be read or isn't valid settings. deps: { fs, validShape, err }.
function readSettingsFile(file, deps) {
  const { fs, validShape, err } = deps;
  // Only a missing directory entry is first run. A failed read after this check is a refusal.
  try { fs.lstatSync(file); }
  catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw err(MESSAGES.read(file));
  }
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch { throw err(MESSAGES.read(file)); }
  let settings;
  try { settings = JSON.parse(text); }
  catch { throw err(MESSAGES.invalid(file)); }
  if (!validShape(settings)) throw err(MESSAGES.invalid(file));
  return settings;
}

// Writes settings whole. existed: whether readSettingsFile found a file before this save.
// deps: { fs, err, log, sleepSync? }. log names a temporary file that couldn't be removed; err makes
// the error; sleepSync(ms) is the wait between rename tries (a test passes its own).
function writeSettingsFile(file, settings, existed, deps) {
  const { fs, err, log } = deps;
  const sleepSync = typeof deps.sleepSync === 'function' ? deps.sleepSync : defaultSleepSync;
  const text = JSON.stringify(settings, null, 2);
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  const cleanUp = () => {
    try { fs.rmSync(temp, { force: true }); }
    catch (cleanupError) { log(`settings: could not remove the temporary file ${path.basename(temp)} in ${path.dirname(file)} [${(cleanupError && cleanupError.code) || 'error'}]`); }
  };
  let fd;
  try { fd = fs.openSync(temp, 'wx'); }
  catch (error) { throw err(MESSAGES.save(file, 'open', error)); }
  // The old settings.json stays in place until the temporary file is written, flushed and closed.
  let failure = null;
  try { fs.writeFileSync(fd, text, { encoding: 'utf8' }); }
  catch (error) { failure = ['write', error]; }
  // The flush is its own call: Node's fast path for a UTF-8 string may not honour writeFileSync's
  // flush option, so the bytes are synced to disk here, before the close and the rename.
  if (!failure) {
    try { fs.fsyncSync(fd); }
    catch (error) { failure = ['flush', error]; }
  }
  try { fs.closeSync(fd); }
  catch (error) { if (!failure) failure = ['close', error]; }
  if (failure) {
    cleanUp();
    throw err(MESSAGES.save(file, failure[0], failure[1]));
  }
  if (existed) {
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temp, file); break; }
      catch (error) {
        const retry = error && RENAME_RETRY_CODES.includes(error.code) && attempt < RENAME_WAITS_MS.length;
        if (!retry) { cleanUp(); throw err(MESSAGES.save(file, 'rename', error)); }
        sleepSync(RENAME_WAITS_MS[attempt]);
      }
    }
    return;
  }
  // A first save: link the finished file into place, which fails if settings.json appeared since
  // the read, then drop the temporary name.
  try { fs.linkSync(temp, file); }
  catch (error) {
    if (error && error.code === 'EEXIST') { cleanUp(); throw err(MESSAGES.appeared(file)); }
    // A drive that has no hard links (FAT32, exFAT, some network shares): the first file is created
    // directly instead, still only if none exists ('wx'), and flushed. Only this one first write can
    // be torn by a crash there; every later save renames. Said in Logs, never passed over.
    cleanUp();
    log(`settings: the drive of ${path.dirname(file)} refused a link${why('link', error)}; the first settings.json is written directly`);
    let created;
    try { created = fs.openSync(file, 'wx'); }
    catch (second) {
      throw err(second && second.code === 'EEXIST' ? MESSAGES.appeared(file) : MESSAGES.save(file, 'create', second));
    }
    let late = null;
    try { fs.writeFileSync(created, text, { encoding: 'utf8' }); fs.fsyncSync(created); }
    catch (error) { late = error; }
    try { fs.closeSync(created); }
    catch (error) { if (!late) late = error; }
    if (late) {
      // This call made the file ('wx'), so removing it removes nothing else, and the next start
      // meets no settings.json (first run) instead of the half-written one it would refuse.
      try { fs.rmSync(file, { force: true }); }
      catch (removeError) { log(`settings: could not remove the half-written settings.json in ${path.dirname(file)} [${(removeError && removeError.code) || 'error'}]`); }
      throw err(MESSAGES.save(file, 'create', late));
    }
    return;
  }
  cleanUp();
}

module.exports = { readSettingsFile, writeSettingsFile, MESSAGES, RENAME_RETRY_CODES, RENAME_WAITS_MS };
