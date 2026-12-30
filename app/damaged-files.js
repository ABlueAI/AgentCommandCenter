'use strict';
// Mako's own saved files whose content it refuses (S74, app/e2e/damaged-files.js).
//
// A power cut or a failing disk can leave a saved file zero-filled or cut short; one a newer Mako
// wrote is refused the same way. Three of them switch something off for good, because Mako never writes over a file it can't read:
//   settings.json         nothing in the window works;
//   session-memory.json   no session is recorded and Resume offers nothing;
//   agent-records.json    agent names, stored badges and Remove for Mako's own folders are gone.
// The renderer lists them (list) and, on Blue's click, has one set aside (setAside): the file is
// renamed beside itself, never deleted, and Mako starts a new one at its next save.
//
// Only a file whose CONTENT is refused is damaged. One that is locked, unreadable, or not a plain file
// is left alone, since its content may be fine; it is looked at again right before the rename.

const path = require('path');

const FILES = Object.freeze({
  settings: 'settings.json',
  sessions: 'session-memory.json',
  agents: 'agent-records.json',
});

const two = (n) => String(n).padStart(2, '0');
function stamp(d) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

// look: { settings, sessions, agents }, each a function that reads the file as Mako does and returns
// 'damaged' (its content is refused), 'fine' (it reads well, or there is none) or 'unread'.
function createDamagedFiles({ userDataDir, fs, look, now = () => new Date() }) {
  const known = (id) => typeof id === 'string' && Object.hasOwn(FILES, id);

  function list() {
    return Object.keys(FILES).filter((id) => look[id]() === 'damaged')
      .map((id) => ({ id, name: FILES[id] }));
  }

  // Returns { ok: true, keptAs, folder } or { ok: false, reason }.
  function setAside(id) {
    if (!known(id)) return { ok: false, reason: 'unknown file' };
    const file = path.join(userDataDir, FILES[id]);
    const seen = look[id]();
    if (seen === 'fine') return { ok: false, reason: 'the file reads well again; restart Mako' };
    if (seen !== 'damaged') return { ok: false, reason: 'the file can\'t be read right now, so another program may be holding it; try again' };
    try {
      if (!fs.lstatSync(file).isFile()) return { ok: false, reason: 'it is not a plain file' };
      const base = `${FILES[id]}.damaged-${stamp(now())}`;
      let keptAs = base;
      // A rename would replace a file of the same name, so a taken name gets a number.
      for (let n = 2; fs.existsSync(path.join(userDataDir, keptAs)); n += 1) keptAs = `${base}-${n}`;
      fs.renameSync(file, path.join(userDataDir, keptAs));
      return { ok: true, keptAs, folder: userDataDir };
    } catch (error) {
      const code = error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(error.code) ? error.code : 'error';
      return { ok: false, reason: `it could not be renamed (${code})` };
    }
  }

  return { list, setAside };
}

module.exports = { createDamagedFiles, FILES };
