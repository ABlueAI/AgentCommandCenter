'use strict';

// S95: where each repository's build mode is kept (docs/PLAN-1.1.md "S95 details"): one small JSON
// file in Mako's userData folder, `build-modes.json`, separate from settings.json so a damaged mode
// file never blocks the rest of Mako's settings, and the reverse.
//
//   { "v": 1, "repos": { "<repo>": { "mode": "full_tilt", "ends": "2026-12-16", "set_at": "<ISO>" } } }
//
// createBuildModeStore({ file, now })
//   read(repo)          what is stored for one repository: undefined when nothing was ever set,
//                       { mode, ends } when set, or { unreadable: reason } when the file can't be
//                       read or parsed. build-mode.js effectiveMode() turns the last into steady
//                       with a notice, never full tilt.
//   names()             the repository names the file has a record for, sorted; [] for a missing
//                       file, null when the file can't be read (build-mode-read.js lists them when
//                       it is asked for a name the file doesn't have)
//   effective(repo)     effectiveMode(read(repo), now()): what the dispatch core and the top bar use
//   set(repo, request)  checks the request (build-mode.js checkSet) and writes it; refuses visibly
//                       (throws) on a bad request or a file it can't read, never overwriting a file
//                       it couldn't parse (Blue may want to recover it)
//
// Writes go to a temporary file in the same folder and are renamed over the old one, so a crash
// mid-write leaves the old file whole.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bm = require('./build-mode');

const MAX_BYTES = 64 * 1024;
// A repository folder's name, as Windows allows it ("My App (old)", "Café", "R&D"): never a space at
// either end, a path character (/ \ : * ? " < > |), a line break, a control or invisible character, or a
// single quote mark (also the curly ones, which PowerShell reads as one); at most 100 characters. Mako
// only uses it as a key in the file, but Mako main types it into a shell for build-mode-read.js, where
// single quotes around it must hold.
// build-mode-read.js reads through read(), so it takes the same.
const REPO_NAME = /^(?!\s)(?!.*\s$)[^\\/:*?"<>|'\u2018-\u201b\u2800\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]{1,100}$/u;
const VERSION = 1;

class BuildModeError extends Error {
  constructor(message) { super(message); this.name = 'BuildModeError'; }
}

function checkRepo(repo) {
  if (typeof repo !== 'string' || !REPO_NAME.test(repo) || repo === '.' || repo === '..' || repo === '__proto__') {
    throw new BuildModeError('not a repository name Mako can keep a mode for: at most 100 characters, no quote mark, no invisible ones, no space at either end');
  }
}

function createBuildModeStore(options) {
  const o = options || {};
  if (typeof o.file !== 'string' || !path.isAbsolute(o.file)) throw new TypeError('build mode store needs an absolute file path');
  const now = typeof o.now === 'function' ? o.now : () => new Date();
  const file = o.file;

  // { ok: true, doc } or { ok: false, reason }. A missing file is an empty store.
  function load() {
    let st;
    try { st = fs.lstatSync(file); } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true, doc: { v: VERSION, repos: {} } };
      return { ok: false, reason: `the file can't be read (${e && e.code ? e.code : 'error'})` };
    }
    if (!st.isFile()) return { ok: false, reason: 'it is not a plain file' };
    if (st.size > MAX_BYTES) return { ok: false, reason: `the file is larger than ${MAX_BYTES} bytes` };
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { ok: false, reason: `the file can't be read (${e && e.code ? e.code : 'error'})` }; }
    let doc;
    try { doc = JSON.parse(text.replace(/^﻿/, '')); } catch { return { ok: false, reason: 'the file is not valid JSON' }; }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.v !== VERSION || !doc.repos || typeof doc.repos !== 'object' || Array.isArray(doc.repos)) {
      return { ok: false, reason: 'the file is not a build-mode file Mako knows' };
    }
    return { ok: true, doc };
  }

  function read(repo) {
    checkRepo(repo);
    const l = load();
    if (!l.ok) return { unreadable: l.reason };
    if (!Object.prototype.hasOwnProperty.call(l.doc.repos, repo)) return undefined;
    const rec = l.doc.repos[repo];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return { unreadable: `the record for ${repo} is not an object` };
    return { mode: rec.mode, ends: rec.ends === undefined ? null : rec.ends };
  }

  function names() {
    const l = load();
    return l.ok ? Object.keys(l.doc.repos).sort() : null;
  }

  function effective(repo) {
    return bm.effectiveMode(read(repo), now());
  }

  function set(repo, request) {
    checkRepo(repo);
    const r = request && typeof request === 'object' ? request : {};
    const bad = bm.checkSet(r, now());
    if (bad) throw new BuildModeError(bad.reason);
    const l = load();
    if (!l.ok) throw new BuildModeError(`The build mode file can't be changed: ${l.reason}. Fix or remove ${path.basename(file)} first.`);
    const repos = { ...l.doc.repos };
    repos[repo] = { mode: r.mode, ends: bm.MODES[r.mode].endRequired ? r.ends : null, set_at: now().toISOString() };
    const text = JSON.stringify({ v: VERSION, repos }, null, 2) + '\n';
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new BuildModeError('The build mode file would grow past its size cap.');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* the temp file may not exist; the write error below is what matters */ }
      throw new BuildModeError(`The build mode could not be saved (${e && e.code ? e.code : 'error'}).`);
    }
    return effective(repo);
  }

  return { read, names, effective, set, file };
}

module.exports = { createBuildModeStore, BuildModeError, MAX_BYTES };
