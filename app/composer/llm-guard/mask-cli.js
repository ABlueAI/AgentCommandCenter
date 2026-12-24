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

const fs = require('node:fs');
const { createSecretMasker, MaskerError, MAX_MASK_CHARS } = require('./secrets');

const EXIT = Object.freeze({ OK: 0, REFUSED: 2, USAGE: 64 });
const USAGE = 'usage: node app/composer/llm-guard/mask-cli.js [file]   (reads stdin when no file)';

// run(argv, io) -> exit code. io: { readFile(path) -> Buffer, readStdin() -> Buffer,
// stdinIsTTY, out(s), err(s), masker? }. Kept apart from process so the test drives it directly.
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
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_) {
    return refuse('the text is not valid UTF-8');
  }

  let r;
  try {
    const masker = io.masker || createSecretMasker();
    r = masker.mask(text);
  } catch (e) {
    return refuse(e instanceof MaskerError ? e.message : `secret masking failed (${(e && e.message) || String(e)})`);
  }
  if (!r || typeof r.text !== 'string' || !Array.isArray(r.masked)) return refuse('the masker gave no text');

  io.out(r.text);
  if (r.masked.length === 0) io.err('mask-cli: clean\n');
  else {
    const types = [...new Set(r.masked.map((m) => m.type))].join('; ');
    io.err(`mask-cli: masked ${r.masked.length} secret${r.masked.length === 1 ? '' : 's'} (${types})\n`);
  }
  return EXIT.OK;
}

if (require.main === module) {
  const code = run(process.argv.slice(2), {
    readFile: (p) => fs.readFileSync(p),
    readStdin: () => fs.readFileSync(0),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
  });
  process.exitCode = code;
}

module.exports = { run, EXIT };
