#!/usr/bin/env node
'use strict';

// S93, the routines half (issue #653, part 2): the injection detector (StackOne's Defender, pinned,
// its model bundled; prompt-injection.js) as a command, for text the scheduled cloud routines and
// builder sessions read from GitHub (a PR body, an issue, a comment) where the Composer's guard
// doesn't run. Defender's model ships inside the package, so it needs no download: it runs in a
// cloud session once `npm ci` has run in app/ (verified 2026-12-26 in a cloud session, with the High
// preset Blue picked on issue #854: the 60 LLM Guard cases in defender-cases.test.js agree 52 of 60,
// the same as on Windows).
//
//   node app/composer/llm-guard/scan-cli.js [file]      reads the file, or stdin when no file
//
// stdout   one JSON line, and never the text itself (it may hold planted instructions):
//          { "state": "clean" | "flagged" | "refused", "chars", "risk", "highest",
//            "flagged": [{ "start", "end", "lines": [first, last], "score", "risk" }], "reason"? }
// stderr   one line: "scan-cli: clean (...)", "scan-cli: flagged N piece(s) (...)" or
//          "scan-cli: refused (<reason>)".
// exit     0 clean; 1 flagged (shown, never dropped: the caller reads the text as suspect data and
//          says so where Blue sees it); 2 refused (the check could not run: the caller treats the
//          text as unchecked and says so, never as clean; S51 details, S93); 64 a usage error.
//
// Refuses: a file that can't be read, stdin that can't be read, text over MAX_SCAN_CHARS (GitHub's
// own cap on a body or comment is 65,536 characters), bytes that aren't valid UTF-8, and every
// DetectorError (a detector that can't load, such as Defender not installed; a child that stops,
// answers out of shape or reports incomplete coverage; a timeout). Empty or whitespace-only input
// is clean with "empty": true in the JSON, and stderr says "(empty input)", so a producer earlier in
// a pipe that wrote nothing isn't hidden behind a plain "clean".

const fs = require('node:fs');
const path = require('node:path');
const tty = require('node:tty');
const { createInjectionDetector } = require('./detector');
const { scan, DetectorError, MAX_SCAN_CHARS } = require('./prompt-injection');

const EXIT = Object.freeze({ CLEAN: 0, FLAGGED: 1, REFUSED: 2, USAGE: 64 });
const USAGE = 'usage: node app/composer/llm-guard/scan-cli.js [file]   (reads stdin when no file)';
const MAX_BYTES = MAX_SCAN_CHARS * 4;

// The 1-based line numbers of [start, end) in text, so a flag can be found without printing it.
function linesOf(text, start, end) {
  const before = (s) => {
    let n = 1;
    for (let i = text.indexOf('\n'); i >= 0 && i < s; i = text.indexOf('\n', i + 1)) n++;
    return n;
  };
  return [before(start), before(Math.max(start, end - 1))];
}

// readStdin(maxBytes) -> Promise<Buffer>: every byte until EOF, or stops once more than maxBytes
// are read (the caller refuses that size).
function readStdin(maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const s = process.stdin;
    s.on('data', (c) => {
      chunks.push(c);
      total += c.length;
      if (total > maxBytes) { s.pause(); s.removeAllListeners('data'); resolve(Buffer.concat(chunks, total)); }
    });
    s.on('end', () => resolve(Buffer.concat(chunks, total)));
    s.on('error', reject);
  });
}

function defaultDetector() {
  return createInjectionDetector({
    // spawnImpl left out: detector.js then starts the child through helper-programs' shared spawn,
    // the one process boundary every app launch uses (helper-programs.test.js).
    scriptPath: path.join(__dirname, 'detector-child.js'), execPath: process.execPath,
  });
}

// run(argv, io) -> Promise of an exit code. io: { readFile(path) -> Buffer, readStdin() ->
// Promise<Buffer>, stdinIsTTY, out(s), err(s), makeDetector? }. Kept apart from process so the test
// drives it directly.
async function run(argv, io) {
  const report = (obj, line, code) => { io.out(`${JSON.stringify(obj)}\n`); io.err(`scan-cli: ${line}\n`); return code; };
  const refuse = (reason) => report({ state: 'refused', reason }, `refused (${reason})`, EXIT.REFUSED);
  if (argv.length > 1) { io.err(`scan-cli: ${USAGE}\n`); return EXIT.USAGE; }
  if (argv.length === 1 && (argv[0] === '-h' || argv[0] === '--help')) { io.err(`${USAGE}\n`); return EXIT.USAGE; }

  let bytes;
  try {
    if (argv.length === 1) bytes = io.readFile(argv[0]);
    else if (io.stdinIsTTY) { io.err(`scan-cli: ${USAGE}\n`); return EXIT.USAGE; }
    else bytes = await io.readStdin();
  } catch (e) {
    return refuse(`the text could not be read: ${(e && e.message) || String(e)}`);
  }
  if (!Buffer.isBuffer(bytes)) return refuse('the text could not be read: no bytes');
  if (bytes.length > MAX_BYTES) return refuse(`the text is over ${MAX_SCAN_CHARS} characters`);

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_) {
    return refuse('the text is not valid UTF-8');
  }
  if (text.length > MAX_SCAN_CHARS) return refuse(`the text is over ${MAX_SCAN_CHARS} characters`);
  if (text.trim() === '') {
    return report({ state: 'clean', empty: true, chars: text.length, risk: 'low', highest: 0, flagged: [] }, 'clean (empty input)', EXIT.CLEAN);
  }

  let det = null;
  let r;
  try {
    det = (io.makeDetector || defaultDetector)();
    await det.load();
    r = await scan(text, (inputs) => det.classify(inputs));
  } catch (e) {
    const reason = e instanceof DetectorError ? e.reason : `the injection check failed (${(e && e.message) || String(e)})`;
    return refuse(reason);
  } finally {
    if (det && typeof det.close === 'function') { try { det.close(); } catch (_) { /* the result above stands */ } }
  }

  const flagged = r.flagged.map((f) => ({ start: f.start, end: f.end, lines: linesOf(text, f.start, f.end), score: f.score, risk: f.risk }));
  const base = { chars: text.length, risk: r.risk, highest: r.highest, flagged };
  if (r.valid) return report({ state: 'clean', ...base }, `clean (risk ${r.risk}, highest score ${r.highest})`, EXIT.CLEAN);
  const where = flagged.map((f) => (f.lines[0] === f.lines[1] ? `line ${f.lines[0]}` : `lines ${f.lines[0]}-${f.lines[1]}`)).join(', ');
  return report({ state: 'flagged', ...base },
    `flagged ${flagged.length} piece${flagged.length === 1 ? '' : 's'} (risk ${r.risk}, highest score ${r.highest}; ${where})`, EXIT.FLAGGED);
}

// A file over the cap is refused before it is read into memory (the stdin path stops at the cap).
function readFileCapped(p) {
  const size = fs.statSync(p).size;
  if (size > MAX_BYTES) return Buffer.alloc(MAX_BYTES + 1); // run() refuses it as over the cap
  return fs.readFileSync(p);
}

if (require.main === module) {
  // Node exits 1 on an uncaught exception, the same code as "flagged": report such a crash as a
  // refusal (exit 2) instead, so a caller never reads a failed check as a verdict.
  process.on('uncaughtException', (e) => {
    try { process.stdout.write(`${JSON.stringify({ state: 'refused', reason: `scan-cli failed: ${(e && e.message) || String(e)}` })}\n`); } catch (_) { /* stdout itself failed: the exit code still says refused */ }
    try { process.stderr.write(`scan-cli: refused (scan-cli failed: ${(e && e.message) || String(e)})\n`); } catch (_) { /* as above */ }
    process.exit(EXIT.REFUSED);
  });
  run(process.argv.slice(2), {
    readFile: readFileCapped,
    readStdin: () => readStdin(MAX_BYTES),
    stdinIsTTY: tty.isatty(0),
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
  }).then((code) => { process.exitCode = code; }, (e) => {
    // run() catches every failure it knows of; anything else still refuses, visibly.
    process.stdout.write(`${JSON.stringify({ state: 'refused', reason: `scan-cli failed: ${(e && e.message) || String(e)}` })}\n`);
    process.stderr.write(`scan-cli: refused (scan-cli failed: ${(e && e.message) || String(e)})\n`);
    process.exitCode = EXIT.REFUSED;
  });
}

module.exports = { run, linesOf, readFileCapped, EXIT };
