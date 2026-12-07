'use strict';
// Issue #364: is the Chromium build the Page Reader's Playwright needs installed?
//
// The Page Reader's MCP server (@playwright/mcp's cli.js) loads `playwright-core` the way Node
// resolves it from the MCP package's own folder, and that copy's browsers.json names the one
// Chromium revision it launches. Playwright installs each revision as `chromium-<revision>` under
// its browsers folder and writes INSTALLATION_COMPLETE inside once the download finished. Any
// other `chromium-<n>` folder is an older or newer build the server won't use, so it doesn't count:
// after a Playwright bump, the refusal names the update instead of letting the pane fail later.
//
// Reads files only: no network, process or spawning. Every path comes from the caller.

const fs = require('fs');
const path = require('path');

const BROWSER_MISSING = 'page-reader-browser-missing';
const BROWSER_UNKNOWN = 'page-reader-browser-unknown';
const INSTALL_MARKER = 'INSTALLATION_COMPLETE';

// Playwright's own rule: PLAYWRIGHT_BROWSERS_PATH wins, and "0" means the playwright-core package's
// own .local-browsers folder (so it needs `coreDir`); on Windows the default is
// %LOCALAPPDATA%\ms-playwright. Null means "leave it to Playwright". A relative override is resolved
// against the current folder here; Playwright may resolve it against INIT_CWD instead.
function browsersRoot(env, platform, coreDir) {
  const custom = env.PLAYWRIGHT_BROWSERS_PATH;
  if (custom === '0') return coreDir ? path.join(coreDir, '.local-browsers') : null;
  if (custom) return path.resolve(custom);
  if (platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'ms-playwright');
  return null;
}

// The playwright-core folder Node would load for a `require('playwright-core/...')` made from
// `fromDir`: <dir>/node_modules/playwright-core for each ancestor <dir> not itself named
// node_modules, nearest first. Null when there is none.
function resolvePlaywrightCore(fromDir) {
  let dir = path.resolve(fromDir);
  for (;;) {
    if (path.basename(dir) !== 'node_modules') {
      const candidate = path.join(dir, 'node_modules', 'playwright-core');
      if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// The Chromium revision a playwright-core folder launches, from its browsers.json. Throws with a
// plain reason when the file is missing, unreadable or has no numeric chromium revision, and when
// chromium has platform-specific builds (`revisionOverrides`), which Playwright installs under
// another folder name: refusing beats guessing which one this PC needs.
function chromiumRevision(coreDir) {
  const file = path.join(coreDir, 'browsers.json');
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
    throw new Error(`could not read ${file}: ${err.message}`);
  }
  const entry = Array.isArray(data && data.browsers) ? data.browsers.find((b) => b && b.name === 'chromium') : null;
  if (entry && entry.revisionOverrides && Object.keys(entry.revisionOverrides).length) {
    throw new Error(`${file} gives chromium platform-specific builds, which this check does not follow`);
  }
  const revision = entry && String(entry.revision);
  if (!revision || !/^\d+$/.test(revision)) throw new Error(`${file} names no chromium revision`);
  return revision;
}

// { ok: true } or { ok: false, error, hint }. `mcpCliPath` is the MCP server's cli.js.
function checkPageReaderBrowser({ mcpCliPath, env = process.env, platform = process.platform }) {
  const core = resolvePlaywrightCore(path.dirname(mcpCliPath));
  const useLocal = env.PLAYWRIGHT_BROWSERS_PATH === '0';
  const root = browsersRoot(env, platform, core);
  if (!root && !useLocal) return { ok: true }; // not Windows and no override: Playwright reports it in the pane
  let revision;
  try {
    if (!core) throw new Error('playwright-core is not installed next to the Playwright MCP server');
    revision = chromiumRevision(core);
  } catch (err) {
    return { ok: false, error: BROWSER_UNKNOWN,
      hint: `Mako could not tell which Chromium build the Page Reader needs (${err.message}): run npm ci in the app folder, then restart Mako.` };
  }
  let names = [];
  try { names = fs.readdirSync(root); } catch (err) {
    // A missing folder means nothing is installed. Any other error (no access, a file where the
    // folder should be) is not something a reinstall fixes, so say what failed instead.
    if (!err || err.code !== 'ENOENT') {
      return { ok: false, error: BROWSER_UNKNOWN, hint: `Mako could not read the Playwright browsers folder ${root} (${err && err.message}).` };
    }
  }
  if (names.includes(`chromium-${revision}`)) {
    if (fs.existsSync(path.join(root, `chromium-${revision}`, INSTALL_MARKER))) return { ok: true };
    return { ok: false, error: BROWSER_MISSING,
      hint: `Chromium build ${revision} did not finish installing (checked ${root}): run npx playwright install chromium in the app folder.` };
  }
  if (names.some((n) => /^chromium-\d+$/.test(n))) {
    return { ok: false, error: BROWSER_MISSING,
      hint: `Playwright was updated and needs Chromium build ${revision}, which is not installed (checked ${root}): run npx playwright install chromium in the app folder.` };
  }
  return { ok: false, error: BROWSER_MISSING,
    hint: `Playwright's Chromium is not installed (checked ${root}): run npx playwright install chromium in the app folder.` };
}

module.exports = { BROWSER_MISSING, BROWSER_UNKNOWN, INSTALL_MARKER, browsersRoot, resolvePlaywrightCore, chromiumRevision, checkPageReaderBrowser };
