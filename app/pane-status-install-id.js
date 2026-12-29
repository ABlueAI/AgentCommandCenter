'use strict';
// The pane-status installation's NONSECRET id, generated once and then stable forever.
//
// It identifies WHICH Mako installation owns a hook group in Claude Code's settings; it
// authenticates nothing and never appears on the wire. It is baked into the shim PATH those settings
// point at, so a new id orphans the groups already installed and makes this installation look like a
// different one to its own removal logic. Stored beside the descriptor rather than inside it: the
// descriptor is deleted on removal, and this installation's identity must survive that.
//
// A new id is made only when the file is missing or its content isn't a valid id, and the log says
// which. Before this module (main.js on 60eff540) any read error minted a new id and wrote it over
// the file, so a file Windows briefly held (a virus scanner) lost the real id for good. Now any other
// read error leaves the file alone: pane status is off for that run (createIdUnreadableController,
// below), and the log says so.
//
// A read that fails for any reason but a missing file is tried again for about a second first
// (RETRY_WAITS_MS): Windows often holds a file for a moment at start-up (a virus scanner, a sync
// client), and before this one such moment turned pane status off for the whole run.
//
// The file system and the wait are passed in, so the tests can make each read fail its own way.

const FILE_NAME = 'pane-status-install-id';
// The waits between tries, about a second in all. It runs once, before the window exists, and only
// waits when a read has failed, so a normal start-up never pauses.
const RETRY_WAITS_MS = Object.freeze([50, 100, 150, 250, 450]);
// A synchronous wait: resolveInstallId runs synchronously at start-up. Atomics.wait is allowed on
// Node's (and Electron main's) main thread.
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

/**
 * deps: { fs, path, userDataPath, pattern (RegExp of a valid id), randomHex () -> new id, log (line, kind),
 *         sleep (ms), optional: the wait between tries (default: a real synchronous wait) }
 * Returns { id, source }: source is 'file', 'minted-missing', 'minted-invalid' or 'temporary'.
 */
function resolveInstallId(deps) {
  const { fs, path, userDataPath, pattern, randomHex } = deps;
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const sleep = typeof deps.sleep === 'function' ? deps.sleep : sleepSync;
  const idPath = path.join(userDataPath, FILE_NAME);
  let why;
  let firstCode = null;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const existing = fs.readFileSync(idPath, 'utf8').trim();
      if (firstCode) log(`pane status: ${FILE_NAME} was held (${firstCode}) and read on try ${attempt + 1}`, 'routine');
      if (pattern.test(existing)) return { id: existing, source: 'file' };
      why = 'invalid';
      break;
    } catch (error) {
      if (error && error.code === 'ENOENT') { why = 'missing'; break; }
      const code = (error && error.code) || 'error';
      if (!firstCode) firstCode = code;
      let waited = false;
      if (attempt < RETRY_WAITS_MS.length) {
        // A wait that throws ends the tries: pane status goes off as below, never a failed start-up.
        try { sleep(RETRY_WAITS_MS[attempt]); waited = true; }
        catch (e) { log(`pane status: couldn't wait to read ${FILE_NAME} again (${(e && e.message) || e}); no more tries`, 'error'); }
      }
      if (waited) continue;
      log(`pane status: couldn't read ${FILE_NAME} (${code}) after trying again; left it as it is. Pane status is off for this run and nothing in Claude Code's settings was changed. Restart Mako; don't edit, move or delete the file by hand. If this shows again after a restart, report this line with its code.`, 'error');
      return { id: randomHex(), source: 'temporary' };
    }
  }
  const minted = randomHex();
  try {
    fs.mkdirSync(userDataPath, { recursive: true });
    fs.writeFileSync(idPath, minted + '\n', 'utf8');
    log(why === 'missing'
      ? `pane status: no ${FILE_NAME} yet; made a new one`
      : `pane status: ${FILE_NAME} didn't hold a valid id; replaced it with a new one`, why === 'missing' ? 'routine' : 'error');
  } catch (error) {
    // A machine we cannot write an id to cannot durably own hooks either. The minted value still lets
    // startup reconciliation run and report honestly; setup fails visibly at the descriptor write.
    log(`pane status: couldn't save a new ${FILE_NAME} (${(error && error.code) || 'error'}); this run uses it from memory only`, 'error');
  }
  return { id: minted, source: why === 'missing' ? 'minted-missing' : 'minted-invalid' };
}

// With a temporary id the real controller would count this installation's own hook groups as
// another's and mark them for reconciliation for good, so that run gets this inert controller
// instead: it writes nothing, and its setup shows as unreadable ("the installation record could not
// be read", pane-status-badge.js) with every action refused by a fixed reason.
const ID_UNREADABLE = 'install-id-unreadable';
function createIdUnreadableController() {
  const setup = Object.freeze({ state: 'malformed', detail: ID_UNREADABLE, versionSupported: false, installedEvents: [] });
  const refuse = async () => ({ ok: false, reason: ID_UNREADABLE, detail: ID_UNREADABLE });
  return {
    start: async () => ({ setupState: 'malformed' }),
    getSetupState: () => setup,
    install: refuse,
    remove: refuse,
    clearStaleLock: refuse,
    enrollPane: () => ({ ok: false, reason: 'malformed' }),
    releasePane: () => false,
    notePaneExit: () => false,
    shutdown: () => false,
  };
}

module.exports = { FILE_NAME, ID_UNREADABLE, RETRY_WAITS_MS, resolveInstallId, createIdUnreadableController };
