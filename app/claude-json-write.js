'use strict';
// Mako's one way to change Claude Code's own `~/.claude.json` (the folder-trust entries for an
// output sandbox and for the apps pane's rooms folder; app/claude-trust.js builds the new text).
//
// Claude Code rewrites that file itself, often, and Mako's lock (main.js `claudeJsonLock`) only
// orders Mako's own writes. Before this module, Mako read the file, built the new text, wrote a
// temporary copy and renamed it over the file with no flush and no second look, so a change Claude
// Code made in between was lost (audit of `main` 60eff540, 2026-12-25). Now:
//   1. the temporary copy is flushed to disk (fsync) before the rename;
//   2. just before the rename the file is read again; if its bytes changed (or it appeared or went
//      away), the copy is thrown away and the work starts again from the new content;
//      A brief hold on that second read (EBUSY, EPERM, EACCES) counts as a change too;
//   3. after `attempts` tries that each saw a change, it refuses (code CHANGED_DURING_WRITE) and
//      leaves the file as it is.
// What stays open: a change landing between the second read and the rename (microseconds, not the
// whole read-build-write span as before). Windows has no compare-and-swap rename.
//
// The file system is passed in, so the tests can stand in for Claude Code writing mid-cycle.

const DEFAULT_ATTEMPTS = 3;

class ClaudeJsonWriteError extends Error {
  constructor(message, code, extra) { super(message); this.code = code; Object.assign(this, extra || {}); }
}

/** The file's bytes, or null when it doesn't exist. Any other read error is thrown as it is. */
function readOrNull(fs, filePath) {
  try { return fs.readFileSync(filePath); }
  catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

// Codes Windows gives while another program (Claude Code, a virus scanner) briefly holds the file.
const TRANSIENT = new Set(['EBUSY', 'EPERM', 'EACCES']);

/** The second read: a brief hold counts as a change, so the try starts again instead of refusing. */
function rereadOrChanged(fs, filePath) {
  try { return { bytes: readOrNull(fs, filePath) }; }
  catch (error) {
    if (error && TRANSIENT.has(error.code)) return { held: true };
    throw error;
  }
}

function sameBytes(a, b) {
  if (a === null || b === null) return a === b;
  return Buffer.compare(a, b) === 0;
}

/** Writes `text` to a new file at `tmp` and flushes it to disk before closing. */
function writeFlushed(fs, tmp, text) {
  const fd = fs.openSync(tmp, 'wx'); // a new file only: never writes through someone else's
  try {
    fs.writeFileSync(fd, Buffer.from(text, 'utf8')); // loops until every byte is written
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * opts:
 *   fs         the file system (readFileSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, rmSync)
 *   filePath   the `~/.claude.json` path
 *   transform  (rawText | null) -> new text; may throw (claude-trust.js throws code UNPARSEABLE)
 *   tmpPath    () -> a fresh, unique temporary path beside filePath
 *   attempts   tries before refusing (default 3)
 * Returns { attempts } (how many tries it took). On a throw, no temporary file is left unless
 * removing it also failed; then the error carries `tmpLeft` with its path.
 */
function writeClaudeJson(opts) {
  const { fs, filePath, transform, tmpPath } = opts || {};
  const attempts = Number.isInteger(opts && opts.attempts) && opts.attempts > 0 ? opts.attempts : DEFAULT_ATTEMPTS;
  for (let i = 1; i <= attempts; i++) {
    const before = readOrNull(fs, filePath);
    const text = transform(before === null ? null : before.toString('utf8'));
    const tmp = tmpPath();
    try {
      writeFlushed(fs, tmp, text);
      const now = rereadOrChanged(fs, filePath);
      if (!now.held && sameBytes(before, now.bytes)) {
        fs.renameSync(tmp, filePath);
        return { attempts: i };
      }
    } catch (error) {
      try { fs.rmSync(tmp, { force: true }); } catch { if (error && typeof error === 'object') error.tmpLeft = tmp; }
      throw error;
    }
    // Changed under us: drop this copy and start again from what is there now.
    try { fs.rmSync(tmp, { force: true }); }
    catch (error) {
      throw new ClaudeJsonWriteError("Couldn't remove Mako's temporary copy of Claude Code's settings file.",
        (error && error.code) || 'TMP_REMOVE_FAILED', { tmpLeft: tmp });
    }
  }
  throw new ClaudeJsonWriteError(
    `Claude Code's settings file kept changing while Mako wrote to it (${attempts} tries), so Mako left it as it is.`,
    'CHANGED_DURING_WRITE', { attempts });
}

module.exports = { ClaudeJsonWriteError, DEFAULT_ATTEMPTS, writeClaudeJson };
