'use strict';
// Run: node app/fence-long-page.test.js
//
// Worker F item 4c (the queue of 2026-12-25): a very long web page. Claude Code saves an MCP result
// over its MAX_MCP_OUTPUT_TOKENS (default 25,000 counted tokens), and any tool result over 100,000
// characters, to
// <its config folder>/projects/<project>/<session>/tool-results/mcp-<server>-<tool>-<time>.txt and tells
// the model to Read it from there (verified: Claude Code 2.1.42's cli.js, "Output has been saved to ..."
// and the "tool-results" folder name, read 2026-12-25; the 2.1.358 build carries the same strings, its
// handling not read). That folder is outside the page reader's
// sandbox, so the fence refuses the Read and the page is lost. This test proves the refusal, and that
// the fence still holds; the fix is not to loosen it but to tell Claude Code to cut the result in place
// (ENABLE_MCP_LARGE_OUTPUT_FILES=0 and MAX_MCP_OUTPUT_TOKENS=16000, app/pty-env.js, checked in
// app/pty-env.test.js).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const FENCE = path.join(__dirname, '..', 'scripts', 'hooks', 'fence-write.js');
const { buildPtyEnv, LARGE_OUTPUT_FILES_ENV_KEY } = require('./pty-env');

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { passed++; process.stdout.write(`  ok  ${label}\n`); } else { failed++; process.stderr.write(`  x FAIL: ${label}\n`); }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-fence-long-page-'));
process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const sandbox = path.join(root, 'outputs');
const claudeHome = path.join(root, 'home', '.claude');
const session = path.join(claudeHome, 'projects', 'C--Users-blue-outputs', '0b5e0f4e-0000-4000-8000-000000000000');
const saved = path.join(session, 'tool-results', 'mcp-playwright-browser_snapshot-1766700000000.txt');
fs.mkdirSync(sandbox, { recursive: true });
fs.mkdirSync(path.dirname(saved), { recursive: true });
fs.writeFileSync(saved, '- generic [ref=e1]: a very long page\n'.repeat(20000));

function fence(filePath, extra) {
  return spawnSync(process.execPath, [FENCE], {
    input: JSON.stringify({ cwd: sandbox, tool_name: 'Read', tool_input: { file_path: filePath, ...(extra || {}) } }),
    encoding: 'utf8', timeout: 30000, env: { ...process.env, BLUE_HELM_CONTROLLED_WEBFETCH_MODE: 'disabled', BLUE_HELM_FENCE_LOG_DIR: '' },
  });
}

// The fault: the file Claude Code points the model at is refused, whole or in parts.
for (const extra of [undefined, { offset: 1, limit: 200 }]) {
  const r = fence(saved, extra);
  assert(r.status === 2 && /\[fence-outside-sandbox\]/.test(r.stderr), `the fence refuses a Read of Claude Code's saved tool result${extra ? ' in parts' : ''} (got ${r.status}: ${r.stderr})`);
}
// The fence is unchanged: the report in the sandbox is still read.
fs.writeFileSync(path.join(sandbox, 'report.md'), '# report\n');
assert(fence('./report.md').status === 0, 'the sandbox report still passes the fence');

// The fix: the page reader's pane tells Claude Code to cut the result in place.
assert(LARGE_OUTPUT_FILES_ENV_KEY === 'ENABLE_MCP_LARGE_OUTPUT_FILES', 'the name is the one Claude Code reads');
const env = buildPtyEnv({ baseEnv: { PATH: 'p' }, fencedRole: true, pageReaderPolicy: require.resolve('./page-reader') });
assert(env.ENABLE_MCP_LARGE_OUTPUT_FILES === '0' && env.MAX_MCP_OUTPUT_TOKENS === '16000',
  'the page reader pane starts with ENABLE_MCP_LARGE_OUTPUT_FILES=0 and MAX_MCP_OUTPUT_TOKENS=16000');

process.stdout.write(`\nfence-long-page: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
