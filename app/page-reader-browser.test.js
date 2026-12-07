'use strict';
// Run: node app/page-reader-browser.test.js
// Issue #364: the Page Reader's browser check requires the exact Chromium build the MCP server's
// playwright-core launches (with Playwright's install marker), not any chromium-* folder.

const fs = require('fs');
const os = require('os');
const path = require('path');
const pb = require('./page-reader-browser');

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function section(name) { process.stdout.write(`\n${name}\n`); }

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-page-reader-browser-'));
function writeCore(dir, revision) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"playwright-core"}');
  if (revision !== undefined) {
    fs.writeFileSync(path.join(dir, 'browsers.json'), JSON.stringify({ browsers: [
      { name: 'chromium-headless-shell', revision: '9999' }, { name: 'chromium', revision },
    ] }));
  }
}
function installBrowser(root, name, complete) {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  if (complete) fs.writeFileSync(path.join(root, name, pb.INSTALL_MARKER), '');
}

try {
  section('Where Playwright keeps its browsers');
  assert(pb.browsersRoot({ PLAYWRIGHT_BROWSERS_PATH: path.join(TMP, 'b') }, 'win32') === path.join(TMP, 'b'), 'PLAYWRIGHT_BROWSERS_PATH wins');
  assert(pb.browsersRoot({ PLAYWRIGHT_BROWSERS_PATH: 'rel' }, 'win32') === path.resolve('rel'), 'a relative override is made absolute');
  assert(pb.browsersRoot({ PLAYWRIGHT_BROWSERS_PATH: '0', LOCALAPPDATA: 'C:\\L' }, 'win32', path.join(TMP, 'core')) === path.join(TMP, 'core', '.local-browsers'),
    "PLAYWRIGHT_BROWSERS_PATH=0 means the playwright-core package's own .local-browsers, as Playwright reads it");
  assert(pb.browsersRoot({ PLAYWRIGHT_BROWSERS_PATH: '0' }, 'win32') === null, 'PLAYWRIGHT_BROWSERS_PATH=0 with no playwright-core known gives no folder');
  assert(pb.browsersRoot({ LOCALAPPDATA: 'C:\\L' }, 'win32') === path.join('C:\\L', 'ms-playwright'), 'Windows default is %LOCALAPPDATA%\\ms-playwright');
  assert(pb.browsersRoot({}, 'linux') === null, 'elsewhere, with no override, Playwright reports it itself');
  assert(pb.checkPageReaderBrowser({ mcpCliPath: path.join(TMP, 'none', 'cli.js'), env: {}, platform: 'linux' }).ok === true,
    'no browsers folder to check means no refusal (unchanged behaviour off Windows)');

  section('Which playwright-core the MCP server loads');
  const app = path.join(TMP, 'app');
  const mcp = path.join(app, 'node_modules', '@playwright', 'mcp');
  fs.mkdirSync(mcp, { recursive: true });
  // The temp folder's own ancestors could hold a stray playwright-core; only assert when none does.
  if (!pb.resolvePlaywrightCore(TMP)) assert(pb.resolvePlaywrightCore(mcp) === null, 'none installed: null');
  else process.stdout.write('  (skipped: a playwright-core above the temp folder)\n');
  writeCore(path.join(app, 'node_modules', 'playwright-core'), '1252');
  assert(pb.resolvePlaywrightCore(mcp) === path.join(app, 'node_modules', 'playwright-core'), 'a hoisted copy is found from the MCP folder');
  writeCore(path.join(mcp, 'node_modules', 'playwright-core'), '1255');
  assert(pb.resolvePlaywrightCore(mcp) === path.join(mcp, 'node_modules', 'playwright-core'), "the MCP package's own nested copy wins, as Node resolves it");
  assert(pb.chromiumRevision(pb.resolvePlaywrightCore(mcp)) === '1255', "the revision comes from that copy's browsers.json chromium entry");

  section('Unreadable browser lists refuse visibly');
  const bad = path.join(TMP, 'bad');
  writeCore(path.join(bad, 'nobrowsers'));
  let threw = '';
  try { pb.chromiumRevision(path.join(bad, 'nobrowsers')); } catch (e) { threw = e.message; }
  assert(/could not read/.test(threw), 'a missing browsers.json throws a plain reason');
  writeCore(path.join(bad, 'nonnumeric'), 'abc');
  threw = '';
  try { pb.chromiumRevision(path.join(bad, 'nonnumeric')); } catch (e) { threw = e.message; }
  assert(/names no chromium revision/.test(threw), 'a non-numeric revision throws');
  const overridden = path.join(bad, 'overridden');
  writeCore(overridden, '1255');
  fs.writeFileSync(path.join(overridden, 'browsers.json'), JSON.stringify({ browsers: [
    { name: 'chromium', revision: '1255', revisionOverrides: { 'win64': '1250' } }] }));
  threw = '';
  try { pb.chromiumRevision(overridden); } catch (e) { threw = e.message; }
  assert(/platform-specific builds/.test(threw), 'a chromium revisionOverrides entry throws rather than guessing the folder');
  const lonely = path.join(TMP, 'lonely', 'node_modules', '@playwright', 'mcp');
  fs.mkdirSync(lonely, { recursive: true });
  const unknown = pb.checkPageReaderBrowser({ mcpCliPath: path.join(lonely, 'cli.js'), env: { PLAYWRIGHT_BROWSERS_PATH: path.join(TMP, 'b0') }, platform: 'win32' });
  // The temp folder's own ancestors could hold a stray playwright-core; only assert when none does.
  if (!pb.resolvePlaywrightCore(lonely)) {
    assert(unknown.ok === false && unknown.error === pb.BROWSER_UNKNOWN && /npm ci/.test(unknown.hint), 'no playwright-core: refused as unknown, with npm ci as the fix');
  } else process.stdout.write('  (skipped: a playwright-core above the temp folder)\n');

  section('Only the exact, finished build passes');
  const cli = path.join(mcp, 'cli.js');
  const check = (root) => pb.checkPageReaderBrowser({ mcpCliPath: cli, env: { PLAYWRIGHT_BROWSERS_PATH: root }, platform: 'win32' });
  const none = check(path.join(TMP, 'absent'));
  assert(none.ok === false && none.error === pb.BROWSER_MISSING && /Chromium is not installed \(checked .+\): run npx playwright install chromium/.test(none.hint),
    'no browsers folder: refused as not installed');
  const stale = path.join(TMP, 'stale');
  installBrowser(stale, 'chromium-1252', true);
  const staleR = check(stale);
  assert(staleR.ok === false && staleR.error === pb.BROWSER_MISSING && /Playwright was updated and needs Chromium build 1255/.test(staleR.hint),
    'an older finished build (chromium-1252) is refused and the hint names the build needed');
  const half = path.join(TMP, 'half');
  installBrowser(half, 'chromium-1255', false);
  const halfR = check(half);
  assert(halfR.ok === false && /did not finish installing/.test(halfR.hint), 'the right build without INSTALLATION_COMPLETE is refused as unfinished');
  const good = path.join(TMP, 'good');
  installBrowser(good, 'chromium-1252', true);
  installBrowser(good, 'chromium-1255', true);
  assert(check(good).ok === true, 'the exact build with its install marker passes, whatever else is there');
  const shell = path.join(TMP, 'shell');
  installBrowser(shell, 'chromium_headless_shell-1255', true);
  assert(check(shell).ok === false, 'the headless shell alone does not count as Chromium');
  assert(staleR.hint.includes(`(checked ${stale})`) && halfR.hint.includes(`(checked ${half})`) && none.hint.includes('(checked '),
    'every missing-build hint names the folder it checked');
  const notDir = path.join(TMP, 'not-a-folder');
  fs.writeFileSync(notDir, 'x');
  const notDirR = check(notDir);
  assert(notDirR.ok === false && notDirR.error === pb.BROWSER_UNKNOWN && notDirR.hint.includes(notDir),
    'a browsers path that is a file is refused as unreadable, not as "not installed"');
  // PLAYWRIGHT_BROWSERS_PATH=0: the browsers live in the resolved playwright-core's .local-browsers.
  const local = path.join(mcp, 'node_modules', 'playwright-core', '.local-browsers');
  const checkLocal = () => pb.checkPageReaderBrowser({ mcpCliPath: cli, env: { PLAYWRIGHT_BROWSERS_PATH: '0' }, platform: 'win32' });
  assert(checkLocal().ok === false, 'with PLAYWRIGHT_BROWSERS_PATH=0 and nothing in .local-browsers: refused');
  installBrowser(local, 'chromium-1255', true);
  assert(checkLocal().ok === true, 'with PLAYWRIGHT_BROWSERS_PATH=0 the build in .local-browsers passes');
  const overMcp = path.join(TMP, 'over', 'node_modules', '@playwright', 'mcp');
  fs.mkdirSync(overMcp, { recursive: true });
  fs.mkdirSync(path.join(overMcp, 'node_modules', 'playwright-core'), { recursive: true });
  fs.writeFileSync(path.join(overMcp, 'node_modules', 'playwright-core', 'package.json'), '{}');
  fs.writeFileSync(path.join(overMcp, 'node_modules', 'playwright-core', 'browsers.json'),
    JSON.stringify({ browsers: [{ name: 'chromium', revision: '1255', revisionOverrides: { 'win64': '1250' } }] }));
  const overR = pb.checkPageReaderBrowser({ mcpCliPath: path.join(overMcp, 'cli.js'), env: { PLAYWRIGHT_BROWSERS_PATH: good }, platform: 'win32' });
  assert(overR.ok === false && overR.error === pb.BROWSER_UNKNOWN && /platform-specific/.test(overR.hint),
    'chromium with platform-specific builds is refused visibly, even with a matching folder installed');

  section("This checkout's Page Reader");
  const realCli = path.join(__dirname, 'node_modules', '@playwright', 'mcp', 'cli.js');
  if (fs.existsSync(realCli)) {
    const core = pb.resolvePlaywrightCore(path.dirname(realCli));
    let rev = '';
    try { rev = pb.chromiumRevision(core); } catch (e) { rev = ''; }
    assert(core && /^\d+$/.test(rev), `the installed MCP server's playwright-core names a Chromium revision (${rev || 'none'})`);
    // Node's own resolver is the oracle: the folder found is the one cli.js's require loads.
    const loaded = require.resolve('playwright-core/lib/utilsBundle', { paths: [path.dirname(realCli)] });
    const loadedCore = loaded.slice(0, loaded.lastIndexOf(`${path.sep}playwright-core${path.sep}`) + `${path.sep}playwright-core`.length);
    assert(core === loadedCore, `the folder found is the playwright-core Node loads for the MCP server (${path.relative(__dirname, loadedCore)})`);
  } else process.stdout.write('  (skipped: npm ci not run, no @playwright/mcp)\n');
} catch (err) {
  process.stderr.write(`  ✗ FAIL: ${err && err.stack ? err.stack : err}\n`);
  failed++;
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

process.stdout.write(`\npage-reader-browser: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
