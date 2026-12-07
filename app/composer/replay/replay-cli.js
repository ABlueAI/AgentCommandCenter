'use strict';
// Run: node app/composer/replay/replay-cli.js --test-set <file> --out <report.json>
//
// S85: runs the offline replay (replay.js) and writes the pass-bar report as JSON, with the text
// form on stdout. Exit 0 on PASS, 1 on FAIL or INCOMPLETE, 2 on a usage or test-set error, 3 when
// the replay itself crashed (no report).
//
// Privacy guard: a test set marked "private" (Blue's real tasks and answer key) and its report must
// sit outside this repository, which is public. The CLI refuses either path inside it rather than
// write a private answer key or task wording where a commit could pick it up.

const fs = require('node:fs');
const path = require('node:path');
const replay = require('./replay');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a !== '--test-set' && a !== '--out') throw new Error(`unknown argument: ${a}`);
    const v = argv[i + 1];
    if (typeof v !== 'string' || v.startsWith('--')) throw new Error(`${a} needs a value`);
    out[a === '--test-set' ? 'testSet' : 'out'] = path.resolve(v);
    i++;
  }
  if (!out.testSet) throw new Error('--test-set is required');
  if (!out.out) throw new Error('--out is required');
  return out;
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
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw new Error(`can't resolve ${cur} (${e.code || e.message})`);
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

function privacyRefusal(set, opts, repoRoot = REPO_ROOT) {
  if (!set.private) return null;
  if (isInside(opts.testSet, repoRoot)) return `a private test set must stay outside the repository (${repoRoot})`;
  if (isInside(path.resolve(set.dir, set.role_prompt_file), repoRoot)) return 'a private test set\'s role prompt must stay outside the repository';
  if (isInside(opts.out, repoRoot)) return 'a private test set\'s report must be written outside the repository';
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
  const result = await replay.runReplay(set, { log: (m) => process.stderr.write(`  ${m}\n`) });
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

module.exports = { parseArgs, privacyRefusal, isInside, main, REPO_ROOT };
