'use strict';
// Run: node app/fence-reader-friction.test.js
//
// Issue #684: ordinary paths still pass the path fence, and an ordinary public page still passes the Page
// Reader's check. Uses the tracked files, or the copies in MAKO_FENCE_READER_UNDER_TEST
// (app/fence-reader-break-it.test.js's control run).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const UNDER_TEST = process.env.MAKO_FENCE_READER_UNDER_TEST;
const FILES = UNDER_TEST
  ? { fence: path.join(UNDER_TEST, 'fence-write.js'), page: path.join(UNDER_TEST, 'page-reader.js') }
  : { fence: path.join(REPO, 'scripts', 'hooks', 'fence-write.js'), page: path.join(__dirname, 'page-reader.js') };
const page = require(FILES.page);

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) passed++;
  else { failed++; process.stderr.write(`  x FAIL: ${label}\n`); }
}
let n = 0;

// The path fence with ordinary paths.
{
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-fence-friction-'));
  process.once('exit', () => fs.rmSync(sandbox, { recursive: true, force: true }));
  fs.mkdirSync(path.join(sandbox, 'sub'));
  fs.writeFileSync(path.join(sandbox, 'notes.txt'), 'x');
  for (const p of ['notes.txt', 'sub/new.txt', './report.md', path.join(sandbox, 'notes.txt'), 'name~with-tilde.md', 'cost-100%.md',
    // `$` inside a name, and `%` not around a name: ordinary file names, not variables (H1's proof, 2026-12-16).
    'price-in-$US.md', 'report$final.md', '50%-off-vs-20%-off.md', 'Some%20Page%20Title.md']) {
    for (const tool of ['Read', 'Write']) {
      n++;
      const r = spawnSync(process.execPath, [FILES.fence], {
        input: JSON.stringify({ cwd: sandbox, tool_name: tool, tool_input: { file_path: p, ...(tool === 'Write' ? { content: 'x' } : {}) } }),
        encoding: 'utf8', timeout: 30000, env: { ...process.env, BLUE_HELM_CONTROLLED_WEBFETCH_MODE: 'disabled', BLUE_HELM_FENCE_LOG_DIR: '' },
      });
      assert(r.status === 0, `friction ${n} (${tool} ${JSON.stringify(p)}) passes the fence (got ${r.status}: ${r.stderr})`);
    }
  }
}

(async () => {
  n++;
  const r = await page.resolvePageUrl('https://www.reddit.com/r/test/', async () => [{ address: '151.101.1.140', family: 4 }, { address: '2a04:4e42::396', family: 6 }]);
  assert(r.ok === true && r.address === '151.101.1.140', `friction ${n}: a public page passes the Page Reader's check`);
  process.stdout.write(`(${n} friction cases)\nfence-reader-friction: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stderr.write(`fence-reader-friction: crashed: ${e && e.stack}\n`); process.exit(1); });
