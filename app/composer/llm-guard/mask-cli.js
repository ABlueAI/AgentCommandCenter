#!/usr/bin/env node
'use strict';

// S93, the routines half (issue #653, part 1): LLM Guard's secret masking as a command, for text
// that leaves Mako for GitHub from where the Composer's guard doesn't run (the scheduled cloud
// routines and builder sessions posting a comment, a PR body or a review). It needs no model and
// no npm install: secrets.js and its generated patterns use only Node's own modules, so it runs in
// a cloud session from a fresh clone.
//
//   node app/composer/llm-guard/mask-cli.js [file]      reads the file, or stdin when no file
//
// stdout   the text with each secret replaced by "[secret masked: <type>]" (secrets.js), or
//          nothing at all when it refuses, so a refused body is never posted half-masked.
// stderr   one line: "mask-cli: clean", "mask-cli: masked N secret(s) (<types>)" or
//          "mask-cli: refused (<reason>)".
// exit     0 clean or masked (post stdout); 2 refused (post nothing; S51 details, S93: a masker
//          that can't run refuses visibly, never passes text unchecked); 64 a usage error.
//
// Refuses: a file that can't be read, more than one argument, stdin that is a terminal (nothing
// piped in), text over MAX_MASK_CHARS, bytes that aren't valid UTF-8 (a decoder would swap them
// for U+FFFD and the patterns would read different text than GitHub gets), and any MaskerError.
// Passes through unchanged: clean text, byte for byte, CRLF line ends and a leading UTF-8 BOM
// included. Empty or whitespace-only input is clean, and stderr says "(empty input)", so a
// producer earlier in a pipe that wrote nothing isn't hidden behind a plain "clean".
//
// stdin is read from fd 0 directly (readStdinSync), never through process.stdin: creating that
// stream (even reading process.stdin.isTTY) makes a pipe non-blocking on Linux, and a plain
// readFileSync(0) then fails with EAGAIN whenever the writer pauses (measured on Node 22, a body
// written in chunks). A read that finds the pipe empty waits briefly and reads again, until EOF.

const fs = require('node:fs');
const tty = require('node:tty');
const { createSecretMasker, MaskerError, MAX_MASK_CHARS } = require('./secrets');

const STDIN_CHUNK = 64 * 1024;
const EAGAIN_WAIT_MS = 5;
const EAGAIN_MAX_WAIT_MS = 60 * 1000;

// readStdinSync(maxBytes, fd = 0) -> Buffer: every byte until EOF, or stops once more than maxBytes
// are read (the caller refuses that size). Throws on a read error, or when the pipe gives nothing
// for EAGAIN_MAX_WAIT_MS in a row.
function readStdinSync(maxBytes, fd = 0) {
  const chunks = [];
  let total = 0;
  let waited = 0;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const buf = Buffer.allocUnsafe(STDIN_CHUNK);
    let n;
    try {
      n = fs.readSync(fd, buf, 0, STDIN_CHUNK, null);
    } catch (e) {
      if (e && e.code === 'EAGAIN') {
        if (waited >= EAGAIN_MAX_WAIT_MS) throw new Error(`stdin gave no bytes for ${EAGAIN_MAX_WAIT_MS / 1000} seconds`);
        Atomics.wait(sleeper, 0, 0, EAGAIN_WAIT_MS);
        waited += EAGAIN_WAIT_MS;
        continue;
      }
      if (e && e.code === 'EOF') break; // Windows: a closed pipe
      throw e;
    }
    if (n === 0) break;
    waited = 0;
    chunks.push(buf.subarray(0, n));
    total += n;
    if (total > maxBytes) break;
  }
  return Buffer.concat(chunks, total);
}

const EXIT = Object.freeze({ OK: 0, REFUSED: 2, USAGE: 64 });
const USAGE = 'usage: node app/composer/llm-guard/mask-cli.js [file]   (reads stdin when no file)';

// run(argv, io) -> exit code. io: { readFile(path) -> Buffer, readStdin() -> Buffer,
// stdinIsTTY, out(s), err(s), makeMasker? }. Kept apart from process so the test drives it directly.
function run(argv, io) {
  const refuse = (reason) => { io.err(`mask-cli: refused (${reason})\n`); return EXIT.REFUSED; };
  if (argv.length > 1) { io.err(`mask-cli: ${USAGE}\n`); return EXIT.USAGE; }
  if (argv.length === 1 && (argv[0] === '-h' || argv[0] === '--help')) { io.err(`${USAGE}\n`); return EXIT.USAGE; }

  let bytes;
  try {
    if (argv.length === 1) bytes = io.readFile(argv[0]);
    else if (io.stdinIsTTY) { io.err(`mask-cli: ${USAGE}\n`); return EXIT.USAGE; }
    else bytes = io.readStdin();
  } catch (e) {
    return refuse(`the text could not be read: ${(e && e.message) || String(e)}`);
  }
  if (!Buffer.isBuffer(bytes)) return refuse('the text could not be read: no bytes');
  // Checked on bytes first: a huge input is refused before it is decoded.
  if (bytes.length > MAX_MASK_CHARS * 4) return refuse(`the text is over ${MAX_MASK_CHARS} characters`);

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (_) {
    return refuse('the text is not valid UTF-8');
  }

  let r;
  try {
    const masker = (io.makeMasker || createSecretMasker)();
    r = masker.mask(text);
  } catch (e) {
    return refuse(e instanceof MaskerError ? e.message : `secret masking failed (${(e && e.message) || String(e)})`);
  }
  if (!r || typeof r.text !== 'string' || !Array.isArray(r.masked)) return refuse('the masker gave no text');

  io.out(r.text);
  if (r.masked.length === 0) io.err(text.trim() === '' ? 'mask-cli: clean (empty input)\n' : 'mask-cli: clean\n');
  else {
    const types = [...new Set(r.masked.map((m) => m.type))].join('; ');
    io.err(`mask-cli: masked ${r.masked.length} secret${r.masked.length === 1 ? '' : 's'} (${types})\n`);
  }
  return EXIT.OK;
}

if (require.main === module) {
  const code = run(process.argv.slice(2), {
    readFile: (p) => fs.readFileSync(p),
    readStdin: () => readStdinSync(MAX_MASK_CHARS * 4),
    stdinIsTTY: tty.isatty(0),
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
  });
  process.exitCode = code;
}

module.exports = { run, readStdinSync, EXIT };
