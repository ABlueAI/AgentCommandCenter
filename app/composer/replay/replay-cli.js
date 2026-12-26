'use strict';
// Run: node app/composer/replay/replay-cli.js --test-set <file> --out <report.json> [--result <result.json>]
//
// S85: runs the offline replay (replay.js) and writes the pass-bar report as JSON, with the text
// form on stdout. Exit 0 on PASS, 1 on FAIL or INCOMPLETE, 2 on a usage, test-set or saved-result
// error, 3 when the replay itself crashed or stopped (no report).
//
// --result (S80) saves every answer and grade as the replay goes. Given again with the same test
// set, it resumes: the answers and grades already there are kept, and only what is missing or
// failed is planned or graded (so Blue's 3 calibration cards, added later, cost 3 grades).
//
// Privacy guard: a test set marked "private" (Blue's real tasks and answer key) and its report must
// sit outside this repository, which is public. The CLI refuses either path inside it rather than
// write a private answer key or task wording where a commit could pick it up. D-124 rec 1 also keeps
// them out of Blue's Obsidian vault (issue #551): any folder holding a `.obsidian` folder counts as a
// vault, so the CLI needs no vault setting, and refuses a private test set, role prompt or report
// inside one.

const fs = require('node:fs');
const path = require('node:path');
const replay = require('./replay');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const FLAGS = { '--test-set': 'testSet', '--out': 'out', '--result': 'result' };
// Windows paths are case-insensitive, so two spellings of one file are the same file.
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!Object.prototype.hasOwnProperty.call(FLAGS, a)) throw new Error(`unknown argument: ${a}`);
    const v = argv[i + 1];
    if (typeof v !== 'string' || v.startsWith('--')) throw new Error(`${a} needs a value`);
    out[FLAGS[a]] = path.resolve(v);
    i++;
  }
  if (!out.testSet) throw new Error('--test-set is required');
  if (!out.out) throw new Error('--out is required');
  if (out.result && (samePath(out.result, out.out) || samePath(out.result, out.testSet))) {
    throw new Error('--result must be its own file, not the report or the test set');
  }
  return out;
}

// Writes a file whole or not at all: a stop mid-write leaves the last saved result readable. On
// Windows a virus scanner or the search indexer can hold the file for a moment and refuse the
// rename, so a refused rename is tried again a few times before the error is thrown.
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
function writeFileWhole(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let attempt = 1; ; attempt++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) {
      if (attempt >= 5 || !RENAME_RETRY_CODES.has(e.code)) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* the rename's error is the one to report */ }
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * attempt);
    }
  }
}

// Reads a saved result for --result: null when the file isn't there yet (a first run), the checked
// result to resume from otherwise. Throws with the reason when it can't be used.
function readSaved(set, file, log) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error(`saved result not readable: ${file} (${e.code || e.message})`);
  }
  let data;
  try { data = JSON.parse(raw); }
  catch (e) { throw new Error(`saved result is not JSON: ${file} (${e.message})`); }
  return replay.checkSaved(set, data, { log });
}

// Real paths where they exist, so a link into the repository counts as inside it. A path that does
// not exist yet (the report) is judged by its nearest existing parent.
function realish(p) {
  let cur = p;
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); }
    catch (e) {
      // Only a path that doesn't exist yet walks up; any other error (access, a loop, a junction
      // that won't resolve) refuses, so the privacy guard never judges a path it couldn't read.
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') {
        throw new Error(`can't resolve ${cur} (${e.code || e.message}), so the privacy guard can't tell whether it is inside the repository or a vault; fix that folder's permissions or use another path`);
      }
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}
function isInside(child, parent) {
  const rel = path.relative(realish(parent), realish(child));
  const up = rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../');
  return rel === '' || (!up && !path.isAbsolute(rel));
}

// The Obsidian vault a path sits in: the nearest folder at or above it that holds a `.obsidian`
// folder, or null. It walks up both the real path (a link out of the vault into it counts) and the
// path as given (a link inside the vault that points out of it still counts, since Obsidian follows
// it; issue #595). A folder that can't be checked (access denied, a loop) refuses rather than
// passing, like realish.
function vaultAbove(start) {
  let cur = start;
  for (;;) {
    const marker = path.join(cur, '.obsidian');
    try { if (fs.statSync(marker).isDirectory()) return cur; }
    catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') {
        throw new Error(`can't check whether ${cur} is an Obsidian vault (${e.code || e.message}), so a private test set is refused until it can be checked; fix that folder's permissions or use another path`);
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}
function vaultRoot(p) {
  return vaultAbove(realish(p)) || vaultAbove(path.resolve(p));
}

// Runs one check and, if it can't finish, says which path it was judging (issue #595), so a refusal
// points at the test set, its role prompt or the report rather than leaving Blue to guess.
function checking(label, fn) {
  try { return fn(); }
  catch (e) { throw new Error(`while checking ${label}: ${e.message}`); }
}

function privacyRefusal(set, opts, repoRoot = REPO_ROOT) {
  if (!set.private) return null;
  const rolePrompt = path.resolve(set.dir, set.role_prompt_file);
  const TEST_SET = `the test set (${opts.testSet})`;
  const ROLE_PROMPT = `its role prompt (${rolePrompt})`;
  const REPORT = `the report path (${opts.out})`;
  if (checking(TEST_SET, () => isInside(opts.testSet, repoRoot))) return `a private test set must stay outside the repository (${repoRoot})`;
  if (checking(ROLE_PROMPT, () => isInside(rolePrompt, repoRoot))) return 'a private test set\'s role prompt must stay outside the repository';
  if (checking(REPORT, () => isInside(opts.out, repoRoot))) return 'a private test set\'s report must be written outside the repository';
  let vault = checking(TEST_SET, () => vaultRoot(opts.testSet));
  if (vault) return `a private test set must stay outside the Obsidian vault (${vault})`;
  vault = checking(ROLE_PROMPT, () => vaultRoot(rolePrompt));
  if (vault) return `a private test set's role prompt must stay outside the Obsidian vault (${vault})`;
  vault = checking(REPORT, () => vaultRoot(opts.out));
  if (vault) return `a private test set's report must be written outside the Obsidian vault (${vault})`;
  // The saved result holds every answer the planner gave, so it is as private as the test set.
  if (opts.result) {
    const RESULT = `the saved result (${opts.result})`;
    if (checking(RESULT, () => isInside(opts.result, repoRoot))) return 'a private test set\'s saved result must be written outside the repository';
    vault = checking(RESULT, () => vaultRoot(opts.result));
    if (vault) return `a private test set's saved result must be written outside the Obsidian vault (${vault})`;
  }
  return null;
}

async function main(argv) {
  let opts;
  try { opts = parseArgs(argv); }
  catch (e) { process.stderr.write(`replay: ${e.message}\n`); return 2; }
  let set;
  try { set = replay.loadTestSet(opts.testSet); }
  catch (e) { process.stderr.write(`replay: ${e.message}\n`); return 2; }
  let refusal;
  try { refusal = privacyRefusal(set, opts); }
  catch (e) { refusal = e.message; }
  if (refusal) { process.stderr.write(`replay: refused: ${refusal}\n`); return 2; }
  const log = (m) => process.stderr.write(`  ${m}\n`);
  let prior = null;
  let save = null;
  if (opts.result) {
    try { prior = readSaved(set, opts.result, log); }
    catch (e) { process.stderr.write(`replay: ${e.message}\n`); return 2; }
    if (prior) log(`resuming from ${opts.result}`);
    try { fs.mkdirSync(path.dirname(opts.result), { recursive: true }); }
    catch (e) { process.stderr.write(`replay: can't make the saved result's folder: ${e.message}\n`); return 2; }
    save = (data) => {
      try { writeFileWhole(opts.result, JSON.stringify(data, null, 2) + '\n'); }
      catch (e) { throw new replay.ReplayError(`could not save the result to ${opts.result} (${e.code || e.message})`); }
    };
  }
  let result;
  try { result = await replay.runReplay(set, { log, prior, save }); }
  catch (e) {
    if (!(e instanceof replay.ReplayError)) throw e;
    process.stderr.write(`replay: stopped: ${e.message}\n`);
    return 3;
  }
  const report = replay.passBarReport(result);
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(replay.formatReport(report));
  return report.verdict === 'PASS' ? 0 : 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    process.stderr.write(`replay crashed: ${(e && e.stack) || e}\n`);
    process.exitCode = 3;
  });
}

module.exports = { parseArgs, privacyRefusal, isInside, vaultRoot, writeFileWhole, main, REPO_ROOT };
