'use strict';
// S18/S81 (docs/COMPOSER-V1.md V3: "Every node and card shows its model"): which model each Claude pane
// really runs on, for the brain tab.
//
// One invoke-only channel, `pane-models`: trusted-sender gate -> for each pane Mako started a Claude
// session in, the newest reply in Claude Code's own session record -> { label: 'Opus 5.6', effort: 'high' }.
// What Mako asked for at the start would not do: a role file, a project's settings or `/model` typed in the
// pane can each decide it, and the record names the model that answered.
//
// The record holds the whole conversation. Only a model's short name and an effort word leave this file: no
// text, no path, no session id. It takes nothing from the renderer and writes nothing.
//
// Checked on Claude Code's records of 2026-12-30 (not a documented format):
//   <projects folder>/<folder>/<session id>.jsonl   one JSON object a line; a reply is type "assistant" with
//                                               message.model, and `effort` beside it
// The folder is not worked out from the pane's own (the id is unique, so every folder is looked in once).

const nodeFsp = require('node:fs/promises');
const path = require('node:path');

const FIRST_TAIL = 256 * 1024;         // a long session is never read whole: its end holds the newest reply
const MAX_READ = 4 * 1024 * 1024;      // looked at when the end is one large tool result; also the most read at once
const SEARCH_EVERY_MS = 15 * 1000;     // a pane with no record yet (nothing sent to it): don't look at every refresh
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MODEL_ID = /^[a-z0-9][a-z0-9.:-]{0,79}$/i;
const FAILS_BEFORE_UNKNOWN = 3;        // reads in a row that fail before a known model is no longer trusted
const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
const NEWLINE = 10;

const gone = (e) => Boolean(e) && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
// Fixed words only: an error's message can hold a path.
const codeOf = (e) => [e && e.code, e && e.name].find((c) => typeof c === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(c)) || 'unknown';

// 'claude-opus-5-6' -> 'Opus 5.6'; a name of another shape is shown as it is, without 'claude-' or its date.
function modelLabel(id) {
  if (typeof id !== 'string') return '';
  const bare = id.replace(/\[[^\]]*\]$/, '');
  if (!MODEL_ID.test(bare)) return '';
  const name = bare.replace(/-\d{8}$/, '').replace(/^claude-/i, '');
  const m = /^([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?$/i.exec(name);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : name.slice(0, 40);
}

// The model of one record line, or null for a line that is no reply of the pane's own agent. A helper's
// reply (isSidechain) and Claude Code's own notices (model "<synthetic>") say nothing about the pane. A reply
// that names no model Mako can read is UNREAD: Claude Code changed its record, and that is said, not hidden.
const UNREAD = Object.freeze({ unreadable: true });
function replyModel(line) {
  if (!line.includes('"assistant"')) return null;
  let r;
  try { r = JSON.parse(line.toString('utf8')); } catch { return null; }
  if (!r || r.type !== 'assistant' || r.isSidechain === true) return null;
  if (r.message && r.message.model === '<synthetic>') return null;
  const label = modelLabel(r.message && r.message.model);
  return label ? { label, effort: EFFORTS.includes(r.effort) ? r.effort : '' } : UNREAD;
}

// The newest reply in `buf`, looked for from its end.
function newestReply(buf) {
  let end = buf.length;
  while (end > 0) {
    const nl = buf.lastIndexOf(NEWLINE, end - 1);
    const found = replyModel(buf.subarray(nl + 1, end));
    if (found) return found;
    end = nl;
  }
  return null;
}

/**
 * deps: { projectsDirs: [folder], panes(): iterable of [paneId, sessionId], assessSender(e) -> { ok, reason? },
 *         logRefusal(line), now?, fsp? }
 * handleRead(e) -> { ok: true, panes: { <paneId>: { label, effort } | { unreadable: true } } }
 *                  (a pane with no reply yet is left out) or { ok: false, reason }.
 */
function createPaneModels(deps) {
  const d = deps || {};
  if (!Array.isArray(d.projectsDirs) || !d.projectsDirs.length || !d.projectsDirs.every((p) => typeof p === 'string' && path.isAbsolute(p))) throw new TypeError('pane-model needs projectsDirs, absolute paths');
  const fsp = d.fsp || nodeFsp;
  const now = d.now || Date.now;
  const sessions = new Map(); // session id -> { file, searchedAt, searchFault, size, next, shown, why, logged, fails }

  async function find(sessionId, s) {
    const t = now();
    if (s.searchedAt !== null && t - s.searchedAt < SEARCH_EVERY_MS) {
      if (s.searchFault) throw s.searchFault; // the last search failed: still so until the next one
      return;
    }
    s.searchedAt = t;
    s.searchFault = null;
    let fault = null; // a folder that can't be read doesn't hide a record in another one
    for (const dir of d.projectsDirs) {
      let folders = [];
      try { folders = await fsp.readdir(dir, { withFileTypes: true }); }
      catch (e) { if (!gone(e)) fault = fault || e; }
      for (const f of folders) {
        if (!f.isDirectory()) continue;
        const file = path.join(dir, f.name, `${sessionId}.jsonl`);
        try { if ((await fsp.stat(file)).isFile()) { s.file = file; return; } }
        catch (e) { if (!gone(e)) fault = fault || e; }
      }
    }
    if (fault) { s.searchFault = fault; throw fault; }
  }

  async function readRange(file, start, end) {
    const fh = await fsp.open(file, 'r');
    try {
      const buf = Buffer.alloc(end - start);
      let got = 0;
      while (got < buf.length) {
        const { bytesRead } = await fh.read(buf, got, buf.length - got, start + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      return buf.subarray(0, got);
    } finally { await fh.close(); }
  }

  // Reads what is new since the last time, or the end of the record the first time.
  async function refresh(s) {
    const { size } = await fsp.stat(s.file);
    if (size === s.size) return;
    if (size < s.next) { s.next = 0; s.shown = null; } // written anew
    for (const most of [FIRST_TAIL, MAX_READ]) {
      const start = Math.max(s.next, size - most);
      const buf = await readRange(s.file, start, size);
      const last = buf.lastIndexOf(NEWLINE); // a line still being written waits for the next read
      // A cut first line is skipped, unless the read starts where a line does.
      const from = start === s.next ? 0 : buf.indexOf(NEWLINE) + 1;
      const found = last >= from ? newestReply(buf.subarray(from, last)) : null;
      if (found) { s.shown = found; s.why = 'unknown-form'; }
      // The last read allowed began past bytes never looked at: a newer reply may be among them.
      else if (start > s.next && most === MAX_READ) { s.shown = UNREAD; s.why = 'part-not-read'; }
      if (found || start === s.next || most === MAX_READ) {
        if (last >= 0) s.next = start + last + 1;
        s.size = size;
        return;
      }
    }
  }

  // One Logs line for a run of the same failure.
  function logOnce(s, code) {
    if (s.logged === code) return;
    s.logged = code;
    d.logRefusal(`[brain] the model of a pane could not be read from Claude Code's session record (${code})`);
  }

  async function readOne(sessionId) {
    let s = sessions.get(sessionId);
    if (!s) { s = { file: null, searchedAt: null, searchFault: null, size: -1, next: 0, shown: null, why: '', logged: '', fails: 0 }; sessions.set(sessionId, s); }
    try {
      if (!s.file) await find(sessionId, s);
      if (s.file) await refresh(s);
      s.fails = 0;
      if (s.shown === UNREAD) logOnce(s, s.why);
      else s.logged = '';
    } catch (e) {
      if (gone(e)) { s.file = null; s.searchedAt = null; s.size = -1; s.next = 0; return s.shown; }
      logOnce(s, codeOf(e));
      s.fails += 1;
      // Windows can hold a file for a moment: what was read before still stands, but not for long.
      return s.fails < FAILS_BEFORE_UNKNOWN && s.shown ? s.shown : UNREAD;
    }
    return s.shown;
  }

  let running = null;
  let refused = ''; // the last refusal logged, so a run of them is one line
  async function readAll() {
    const live = new Set();
    const panes = {};
    for (const [paneId, sessionId] of [...d.panes()]) {
      if (typeof paneId !== 'string' || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) continue;
      live.add(sessionId);
      const shown = await readOne(sessionId);
      if (shown) panes[paneId] = { ...shown };
    }
    for (const id of [...sessions.keys()]) if (!live.has(id)) sessions.delete(id);
    return { ok: true, panes };
  }

  function handleRead(e) {
    const sender = d.assessSender(e);
    if (!sender || sender.ok !== true) {
      const why = (sender && sender.reason) || 'untrusted-sender';
      if (refused !== why) { refused = why; d.logRefusal(`[brain] REFUSED: pane-models (${why})`); }
      return Promise.resolve({ ok: false, reason: 'untrusted-sender' });
    }
    refused = '';
    // One pass at a time: a second call while a slow disk answers waits for the same pass.
    if (!running) running = readAll().finally(() => { running = null; });
    return running;
  }

  return { handleRead };
}

// Where a pane's Claude Code keeps its records: under CLAUDE_CONFIG_DIR when Mako was started with it, and
// under Blue's own folder, which fenced panes always use (pty-env.js doesn't pass that variable to them).
function claudeProjectsDirs({ env, home }) {
  const own = path.resolve(env.USERPROFILE || home, '.claude', 'projects');
  return [...new Set(env.CLAUDE_CONFIG_DIR ? [path.resolve(env.CLAUDE_CONFIG_DIR, 'projects'), own] : [own])];
}

module.exports = { createPaneModels, claudeProjectsDirs, modelLabel, FIRST_TAIL, MAX_READ, SEARCH_EVERY_MS };
