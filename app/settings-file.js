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
// meanwhile, so it never replaces a file it didn't read.
//
// Every refusal names the file's folder, so Blue knows where to look.

const path = require('path');
const crypto = require('crypto');

function where(file) { return `settings.json in ${path.dirname(file)}`; }

const MESSAGES = Object.freeze({
  read: (file) => `Cannot read ${where(file)}. Restore access to the file and try again.`,
  invalid: (file) => `Invalid ${where(file)}. Recover the file and try again.`,
  save: (file) => `Cannot save ${where(file)}. Check access to the file and try again.`,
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
// deps: { fs, err, log }. log names a temporary file that couldn't be removed; err makes the error.
function writeSettingsFile(file, settings, existed, deps) {
  const { fs, err, log } = deps;
  const text = JSON.stringify(settings, null, 2);
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  const cleanUp = () => {
    try { fs.rmSync(temp, { force: true }); }
    catch (cleanupError) { log(`settings: could not remove the temporary file ${path.basename(temp)} in ${path.dirname(file)} [${(cleanupError && cleanupError.code) || 'error'}]`); }
  };
  let fd;
  try { fd = fs.openSync(temp, 'wx'); }
  catch { throw err(MESSAGES.save(file)); }
  // The old settings.json stays in place until the temporary file is written, flushed and closed.
  try {
    try { fs.writeFileSync(fd, text, { encoding: 'utf8', flush: true }); }
    finally { fs.closeSync(fd); }
  } catch {
    cleanUp();
    throw err(MESSAGES.save(file));
  }
  if (existed) {
    try { fs.renameSync(temp, file); }
    catch { cleanUp(); throw err(MESSAGES.save(file)); }
    return;
  }
  // A first save: link the finished file into place, which fails if settings.json appeared since
  // the read, then drop the temporary name.
  try { fs.linkSync(temp, file); }
  catch (error) {
    cleanUp();
    throw err(error && error.code === 'EEXIST' ? MESSAGES.appeared(file) : MESSAGES.save(file));
  }
  cleanUp();
}

module.exports = { readSettingsFile, writeSettingsFile, MESSAGES };
