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
//                    'none' (no pane, or no reply yet) | 'same' (nothing new) | 'appended' | 'refused'
//
// A reply already added is not added again (the record's time, per file). A reply over the record's
// 8000 characters is cut whole and says so (CUT_NOTE). A turn whose message the hook couldn't hand
// over (over 16 KiB, missing, not text) and a damaged file are drawn as a notice that sends Blue to
// the raw terminal, so a lost reply never looks like a quiet turn. An event log that refuses the
// record is named in Logs and the reply is tried again at the next check. The reply's words never
// go to Logs: they can quote a worker.

const { sliceWhole } = require('../slice-whole');

const MAX_TEXT = 8000; // contracts.js `message` record: Text(8000)
const MAX_REPLY_FILE_BYTES = 128 * 1024; // a 16 KiB message, every character escaped, fits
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

  function textFor(rec) {
    if (rec.state === 'text' && typeof rec.message === 'string' && rec.message) {
      return rec.message.length > MAX_TEXT ? sliceWhole(rec.message, MAX_TEXT - CUT_NOTE.length) + CUT_NOTE : rec.message;
    }
    return NOTICES[rec.state] || NOTICES.unreadable;
  }

  function check(named) {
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
        problem = e instanceof SyntaxError ? 'not JSON' : ((e && e.code) || 'error');
      }
    }
    const key = rec ? `at:${rec.at}` : `bad:${stamp}`;
    if (prev && prev.key === key) { seen.set(file, { key, stat: stamp, done: true }); return 'same'; }
    if (problem) log(`[composer] the Composer's reply could not be read (${problem}); the brain tab shows a notice`);
    const res = d.append({ kind: 'message', from: 'composer', text: rec ? textFor(rec) : NOTICES.unreadable });
    if (!res || res.ok !== true) {
      log(`[composer] the Composer's reply was not added to the conversation (${(res && res.reason) || 'no answer from the event log'}); it is tried again`);
      return 'refused';
    }
    seen.set(file, { key, stat: stamp, done: true });
    return 'appended';
  }

  // The host ended a pane: its file is read one last time (check(file)), then forgotten.
  function forget(file) { seen.delete(file); }

  return { check, forget };
}

module.exports = { createReplyWatch, MAX_TEXT, MAX_REPLY_FILE_BYTES, CUT_NOTE, NOTICES };
