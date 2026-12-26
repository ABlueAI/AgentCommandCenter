'use strict';

// S80 part 2c (f), second piece: the Stop hook that hands the Composer's reply to the brain tab
// (docs/COMPOSER-V1.md "V2": "Blue's messages, the Composer's replies from its `Stop` hook").
//
// Claude Code runs this as a `Stop` hook command in the COMPOSER pane only: composer-pane-host.js
// writes it into that pane's own --settings (replyHookSettings), with the reply file as its one
// argument. Like receipt-hook.js, whose buildRecord and writeRecord it uses, it takes exactly two
// fields from the payload, `hook_event_name` (must be "Stop") and `last_assistant_message`, and
// writes one record, atomically, to that file. Nothing else is read, kept or written.
//
// WHERE IT GOES: `<userData>/mako-composer-pane/start-<random>/reply.json`, the start folder main
// made for this run of the pane (isReplyFile). The path is an argument, not an environment
// variable, so no other pane can inherit it; a path that doesn't fit writes nothing. main's reply
// watch (composer-reply.js) reads the file and adds the reply to the Composer's event log.
//
// SIZE: as receipt-hook.js, a message over 16 KiB is not written; the record says "oversize", and
// the brain tab shows a notice that sends Blue to the raw terminal.
//
// EXIT CODE: always 0, nothing on stdout or stderr (a hook's output lands in the transcript). A
// reply that never arrives leaves the brain tab without it; the raw terminal still has every turn.

const path = require('path');
const { RECORD_VERSION, STDIN_LIMIT_BYTES, buildRecord, writeRecord, receiptHookSettings } = require('./receipt-hook');

const TOTAL_BUDGET_MS = 2000;
const FILE_RE = /[\\/]mako-composer-pane[\\/]start-[0-9a-z]{1,64}[\\/]reply\.json$/i;

function isAbsoluteAny(p) { return path.win32.isAbsolute(p) || path.posix.isAbsolute(p); }

function isReplyFile(p) {
  if (typeof p !== 'string' || p.length > 1000 || /[\u0000-\u001F]/.test(p)) return false;
  return isAbsoluteAny(p) && FILE_RE.test(p) && !p.split(/[\\/]/).includes('..');
}

// A path that goes into the hook's command line between double quotes: absolute, one line, and with
// no character that could end the quoting or start another command (as lane-receipt.js checks).
function plain(p, label) {
  if (typeof p !== 'string' || !p || p.length > 1000 || !isAbsoluteAny(p) || /["\u0000-\u001F%!^&|<>`$]/.test(p)) {
    throw new TypeError(`reply hook: the ${label} path is not a plain absolute path`);
  }
  return p;
}

function replyHookCommand(nodePath, hookPath, replyFile) {
  const file = plain(replyFile, 'reply file');
  if (!isReplyFile(file)) throw new TypeError('reply hook: the reply file must be reply.json in a Composer start folder');
  return `"${plain(nodePath, 'node')}" "${plain(hookPath, 'reply hook')}" "${file}"`;
}

// The Stop entry for the Composer pane's --settings: the same shape as the receipt hook's.
function replyHookSettings(command) { return receiptHookSettings(command); }

function main() {
  const file = process.argv[2];
  if (!isReplyFile(file)) { process.exitCode = 0; return; }
  const fs = require('fs');
  const watchdog = setTimeout(() => { try { process.exit(0); } catch { /* leaving */ } }, TOTAL_BUDGET_MS);
  if (typeof watchdog.unref === 'function') watchdog.unref();
  let chunks = [];
  let total = 0;
  let over = false;
  process.stdin.on('error', () => { process.exitCode = 0; });
  process.stdin.on('data', (c) => {
    if (over) return;
    total += c.length;
    if (total > STDIN_LIMIT_BYTES) { over = true; chunks = []; return; }
    chunks.push(c);
  });
  process.stdin.on('end', () => {
    process.exitCode = 0;
    const at = new Date().toISOString();
    const record = over ? { v: RECORD_VERSION, at, state: 'oversize', bytes: total } : buildRecord(Buffer.concat(chunks).toString('utf8'), at);
    chunks = [];
    if (!record) return;
    try { writeRecord(fs, file, record); } catch { /* exit 0, nothing printed: see EXIT CODE above */ }
  });
  try { process.stdin.resume(); } catch { process.exitCode = 0; }
}

if (require.main === module) main();

module.exports = { isReplyFile, replyHookCommand, replyHookSettings, buildRecord, writeRecord };
