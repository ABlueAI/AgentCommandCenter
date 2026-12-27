'use strict';

// S80 part 2c (f), second piece: main's reply watch. It reads the Composer pane's reply file
// (reply-hook.js writes it at the end of each turn) and adds each new reply to the Composer's event
// log as one `message` record from `composer` (contracts.js), which the brain tab already draws
// (brain-conversation.js, every 5 seconds). docs/COMPOSER-V1.md "V2": "Drawn from Mako's own event
// log ... the Composer's replies from its `Stop` hook".
//
//   const w = createReplyWatch({ fs, file, append, log });
//   w.check(file?)   reads the running pane's reply file (file()), or the one named (the host's last
//                    read of an ended pane's file, before its folder goes), and answers
//                    'none' (no pane, no reply yet, or a read that failed for a moment) | 'same'
//                    (nothing new) | 'appended' | 'refused'
//   w.ended(file)    the host ended a pane: its file is read one last time, then forgotten; a last
//                    reply that can't be added is named in Logs as lost (only the raw terminal has it)
//
// A reply already added is not added again (the record's time, per file). A reply over the record's
// 8000 characters is cut whole and says so (CUT_NOTE). A turn whose message the hook couldn't hand
// over (over 16 KiB, missing, not text) and a damaged file are drawn as a notice that sends Blue to
// the raw terminal. A read that fails for a moment (EBUSY, EPERM, EACCES: a scanner holding the file
// on Windows) is not called damaged: it is named in Logs and read again at the next check. An event
// log that refuses the record is named in Logs (once per reason) and the reply is kept, with any
// later ones, oldest first (at most MAX_WAITING), and tried again at the next check, except for an ended pane's last read (ended()), which says the reply is lost. One gap
// stays: if the hook itself can't write the file (or never runs), main has nothing to read, so the
// brain tab shows nothing for that turn and only the raw terminal has it. The reply's words never
// go to Logs: they can quote a worker.

const { sliceWhole } = require('../slice-whole');

const MAX_TEXT = 8000; // contracts.js `message` record: Text(8000)
const MAX_REPLY_FILE_BYTES = 128 * 1024; // a 16 KiB message, every character escaped, fits
const MAX_WAITING = 20; // replies kept per file while the event log refuses them
const CUT_NOTE = '\n[The rest of this reply is in the raw terminal.]';
const NOTICES = Object.freeze({
  oversize: '[This reply is over 16 KiB, so it is not shown here. Open the raw terminal to read it.]',
  missing: '[This turn ended with no final message. Open the raw terminal to see it.]',
  not_text: '[This turn\'s final message was not text. Open the raw terminal to see it.]',
  unreadable: '[This reply could not be read. Open the raw terminal to read it.]',
});

function createReplyWatch(deps) {
  const d = deps || {};
  if (!d.fs || typeof d.fs.statSync !== 'function' || typeof d.fs.readFileSync !== 'function') throw new TypeError('composer-reply: fs is required');
  for (const k of ['file', 'append', 'log']) if (typeof d[k] !== 'function') throw new TypeError(`composer-reply: ${k} is required`);
  const log = (line) => { try { d.log(line); } catch { /* the notice still shows */ } };
  const seen = new Map(); // file -> { key: the last added record's time, or a damaged file's stamp; stat }
  const told = new Map(); // file -> the last problem named in Logs, so a lasting one is named once
  // file -> replies the event log refused, oldest first, kept until it takes them (Codex's P2 on
  // c767262: the hook writes each turn over the one file, so a refused reply has no other copy).
  const waiting = new Map();
  function tell(file, what, line) {
    if (told.get(file) === what) return;
    told.set(file, what);
    log(line);
  }

  function textFor(rec) {
    if (rec.state === 'text' && typeof rec.message === 'string' && rec.message) {
      return rec.message.length > MAX_TEXT ? sliceWhole(rec.message, MAX_TEXT - CUT_NOTE.length) + CUT_NOTE : rec.message;
    }
    return NOTICES[rec.state] || NOTICES.unreadable;
  }

  function check(named, last) {
    let file = named;
    if (file === undefined) {
      try { file = d.file(); } catch (e) { log(`[composer] the Composer's reply file could not be found (${(e && e.message) || 'error'})`); return 'none'; }
    }
    if (typeof file !== 'string' || !file) return 'none';
    let st;
    try { st = d.fs.statSync(file); } catch (e) {
      if (e && e.code !== 'ENOENT') log(`[composer] the Composer's reply could not be read (${e.code || 'error'})`);
      return 'none';
    }
    const stamp = `${st.size}:${st.mtimeMs}`;
    const prev = seen.get(file);
    if (prev && prev.stat === stamp && prev.done) return 'same';
    let rec = null;
    let problem = null;
    if (st.size > MAX_REPLY_FILE_BYTES) problem = `the file is ${st.size} bytes, over ${MAX_REPLY_FILE_BYTES}`;
    else {
      try {
        rec = JSON.parse(d.fs.readFileSync(file, 'utf8'));
        if (!rec || typeof rec !== 'object' || rec.v !== 1 || typeof rec.at !== 'string' || typeof rec.state !== 'string') { problem = 'not a reply record'; rec = null; }
      } catch (e) {
        if (!(e instanceof SyntaxError)) {
          // An fs error says nothing about the content: read again at the next check.
          const code = (e && e.code) || 'error';
          if (last) { log(`[composer] the ended Composer pane's last reply was lost: its file could not be read (${code}); only the raw terminal has it`); return 'none'; }
          tell(file, `read:${code}`, `[composer] the Composer's reply could not be read just now (${code}); it is read again at the next check`);
          return 'none';
        }
        problem = 'not JSON';
      }
    }
    const key = rec ? `at:${rec.at}` : `bad:${stamp}`;
    const queue = waiting.get(file) || [];
    if (prev && prev.key === key && !queue.length) { seen.set(file, { key, stat: stamp, done: true }); return 'same'; }
    if (!(prev && prev.key === key) && !queue.some((q) => q.key === key)) {
      if (problem) log(`[composer] the Composer's reply could not be read (${problem}); the brain tab shows a notice`);
      queue.push({ key, text: rec ? textFor(rec) : NOTICES.unreadable });
      while (queue.length > MAX_WAITING) {
        queue.shift();
        log(`[composer] a Composer reply was lost: more than ${MAX_WAITING} replies waited for the event log; only the raw terminal has it`);
      }
    }
    waiting.set(file, queue);
    while (queue.length) {
      const res = d.append({ kind: 'message', from: 'composer', text: queue[0].text });
      if (!res || res.ok !== true) {
        const why = (res && res.reason) || 'no answer from the event log';
        if (last) {
          for (let i = 0; i < queue.length; i++) log(`[composer] the ended Composer pane's last reply was lost: it was not added to the conversation (${why}); only the raw terminal has it`);
        } else tell(file, `append:${why}`, `[composer] the Composer's reply was not added to the conversation (${why}); it is tried again`);
        // What was added is remembered; the file is read again next time, so nothing waiting is skipped.
        return 'refused';
      }
      const doneItem = queue.shift();
      seen.set(file, { key: doneItem.key, stat: null, done: false });
    }
    waiting.delete(file);
    told.delete(file);
    seen.set(file, { key, stat: stamp, done: true });
    return 'appended';
  }

  // The host ended a pane: its file is read one last time, then forgotten.
  function forget(file) { seen.delete(file); told.delete(file); waiting.delete(file); }
  function ended(file) {
    let out;
    try { out = check(file, true); } finally { forget(file); }
    return out;
  }

  return { check: (named) => check(named, false), ended, forget };
}

module.exports = { createReplyWatch, MAX_WAITING, MAX_TEXT, MAX_REPLY_FILE_BYTES, CUT_NOTE, NOTICES };
