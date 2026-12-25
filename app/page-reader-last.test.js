'use strict';
// Mako worker B, queue item 8 (1): the Page Reader's report folder is kept in Mako's settings
// folder, so a report finished before a restart can still be sent to the Reviewer. The saved folder
// is used only if it really holds the report and lies inside the outputs folder.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed++; process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`  ✗ FAIL: ${name}: ${e && e.message}\n`); }
}

const last = require('./page-reader-last');
const pageReaderMod = require('./page-reader');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-reader-last-'));
const userData = path.join(tmp, 'userData');
const outputs = path.join(tmp, 'projects', '.command-center', 'outputs');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(outputs, { recursive: true });
function sandbox(name, withReport) {
  const dir = path.join(outputs, `page-reader-2026-12-25T10-00-0${name}-x`);
  fs.mkdirSync(dir);
  if (withReport) fs.writeFileSync(path.join(dir, 'report.md'), 'Report ' + name);
  return dir;
}
const pick = () => last.savedReportDir({ userDataDir: userData, outputsRoot: outputs, reportFile: 'report.md', role: 'page-reader' });

check('nothing saved yet: no page reader, and no notice', () => {
  const r = pick();
  assert.deepStrictEqual([r.ok, r.error, r.notices.length], [false, 'page-report-no-page-reader', 0]);
});

const a = sandbox(1, true);
const b = sandbox(2, false);
check('a prepared folder is saved in the settings folder, newest first', () => {
  assert.strictEqual(last.recordPrepared(userData, a).ok, true);
  assert.strictEqual(last.recordPrepared(userData, b).ok, true);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, last.FILE), 'utf8'));
  assert.deepStrictEqual(saved.dirs, [b, a]);
});

check('after a restart, the newest folder that really holds a report is used', () => {
  const r = pick();
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.dir, fs.realpathSync.native(a), 'b has no report yet, so a is taken');
});

check('once the newer one has its report, it is taken', () => {
  fs.writeFileSync(path.join(b, 'report.md'), 'Report 2');
  assert.strictEqual(pick().dir, fs.realpathSync.native(b));
});

check('the list keeps at most MAX_DIRS folders, with no repeats', () => {
  for (let i = 0; i < last.MAX_DIRS + 3; i++) last.recordPrepared(userData, a);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, last.FILE), 'utf8'));
  assert.deepStrictEqual(saved.dirs, [a, b]);
  const many = Array.from({ length: last.MAX_DIRS + 2 }, (_, i) => path.join(outputs, `page-reader-n${i}`));
  for (const d of many) last.recordPrepared(userData, d);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(userData, last.FILE), 'utf8')).dirs.length, last.MAX_DIRS);
});

check('a saved folder outside the outputs folder is refused and named in a notice, never used', () => {
  const outside = path.join(tmp, 'page-reader-elsewhere');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'report.md'), 'planted');
  fs.writeFileSync(path.join(userData, last.FILE), JSON.stringify({ dirs: [outside] }));
  const r = pick();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'page-report-no-page-reader');
  assert.strictEqual(r.notices.length, 1);
  assert.match(r.notices[0], /not inside the outputs folder/);
  assert.doesNotMatch(r.notices[0], /elsewhere/, 'the notice gives no path');
});

check('the outputs folder itself, another role\'s folder, and a link into the outputs folder are refused', () => {
  const other = path.join(outputs, 'web-scout-2026-x');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'report.md'), 'x');
  const target = path.join(tmp, 'linked-target');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'report.md'), 'x');
  const link = path.join(outputs, 'page-reader-link');
  fs.symlinkSync(target, link, 'junction');
  fs.writeFileSync(path.join(userData, last.FILE), JSON.stringify({ dirs: [outputs, other, link] }));
  const r = pick();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.notices.length, 3, JSON.stringify(r.notices));
});

check('a report that is a link is not counted as a report', () => {
  const d = sandbox(7, false);
  fs.symlinkSync(path.join(a, 'report.md'), path.join(d, 'report.md'));
  fs.writeFileSync(path.join(userData, last.FILE), JSON.stringify({ dirs: [d] }));
  assert.strictEqual(pick().ok, false);
});

check('a damaged settings file is said, not taken for "nothing saved"', () => {
  fs.writeFileSync(path.join(userData, last.FILE), '{not json');
  const r = pick();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'page-report-saved-unreadable');
  assert.match(r.notices[0], /could not be read/);
  // and recording a new folder replaces it with a good list
  assert.strictEqual(last.recordPrepared(userData, a).ok, true);
  assert.strictEqual(pick().dir, fs.realpathSync.native(a));
});

check('a save that fails returns its error code', () => {
  const r = last.recordPrepared(path.join(tmp, 'no-such', 'dir'), a);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, 'ENOENT');
});

// main.js: prepare saves the folder; the hand-off uses the saved one only when this run prepared none.
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
check('main.js saves each prepared Page Reader folder and logs a failed save', () => {
  const prep = main.slice(main.indexOf("ipcMain.handle('page-reader-prepare'"), main.indexOf("ipcMain.handle('page-report-to-reviewer'"));
  assert.match(prep, /lastPageReaderDir = sandbox\.dir;\r?\n\s*const savedLast = pageReaderLast\.recordPrepared\(app\.getPath\('userData'\), sandbox\.dir\);/);
  assert.match(prep, /if \(!savedLast\.ok\) tlog\(`page-reader-prepare: [^`]*\$\{savedLast\.error\}[^`]*`, 'error'\);/);
});

function loadHandler(deps) {
  const start = main.indexOf("ipcMain.handle('page-report-to-reviewer', async");
  const end = main.indexOf('\n});', start);
  let handler;
  vm.runInNewContext(main.slice(start, end + 4), { fs, path, Buffer, ipcMain: { handle: (_n, fn) => { handler = fn; } }, ...deps });
  return handler;
}

(async () => {
  // The real hand-off, after a restart (lastPageReaderDir null): the saved folder's report is copied.
  fs.writeFileSync(path.join(userData, last.FILE), JSON.stringify({ dirs: [b, a] }));
  const out = fs.mkdtempSync(path.join(tmp, 'reviewer-'));
  const logs = [];
  const deps = {
    pageReaderGate: { assess: () => ({ ok: true }) },
    helperError: (e) => String(e && e.code),
    reportIpcRefusal: () => {},
    lastPageReaderDir: null,
    pageReaderMod,
    pageReaderLast: last,
    app: { getPath: () => userData },
    loadSettings: () => ({ projectsRoot: path.join(tmp, 'projects') }),
    outputSandboxRoot: () => outputs,
    spotlight: require('./spotlight'),
    createOutputSandbox: async () => ({ ok: true, dir: out }),
    preparedReviewerDirs: new Set(),
    tlog: (line, kind) => logs.push([line, kind]),
  };
  try {
    const sent = await loadHandler(deps)({});
    check('after a restart the hand-off sends the saved folder\'s report', () => {
      assert.strictEqual(sent.ok, true, JSON.stringify(sent));
      assert.match(fs.readFileSync(path.join(out, 'report.md'), 'utf8'), /source=page_report\]\nReport.2\n/, 'the newer folder b, now holding its report, is the one sent');
    });
    fs.writeFileSync(path.join(userData, last.FILE), JSON.stringify({ dirs: [path.join(tmp, 'page-reader-elsewhere')] }));
    logs.length = 0;
    const refused = await loadHandler(deps)({});
    check('a saved folder outside the outputs folder is refused, and the reason reaches Logs as an error', () => {
      assert.deepStrictEqual([refused.ok, refused.error], [false, 'page-report-no-page-reader']);
      assert.ok(logs.some(([l, k]) => /not inside the outputs folder/.test(l) && k === 'error'), JSON.stringify(logs));
    });
    const thrown = await loadHandler({ ...deps, outputSandboxRoot: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } })({});
    check('an outputs folder that can\'t be read is a visible refusal', () => {
      assert.deepStrictEqual([thrown.ok, thrown.error], [false, 'page-report-no-page-reader']);
      assert.match(thrown.hint, /outputs folder/);
    });
  } catch (e) {
    failed++; process.stdout.write(`  ✗ FAIL: the hand-off threw: ${e && e.stack}\n`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\npage-reader-last: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
