'use strict';
// Mako worker B, queue item 8 (2): a Claude Video Scout run that crashed leaves its temporary
// folder (the video included). At start-up Mako removes `mako-claude-video-*` folders older than a
// day, real folders only, never one in use, and says how many went and which couldn't.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { sweepClaudeVideoLeftovers, leftoverLogLines, PREFIX } = require('./claude-video-scout-leftovers');
const { analyzeVideo, activeRunDirs } = require('./claude-video-scout');

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { failed++; process.stdout.write(`  ✗ FAIL: ${name}: ${e && e.message}\n`); }
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
function fresh() { return fs.mkdtempSync(path.join(os.tmpdir(), 'cvs-leftovers-')); }
function folder(root, name, ageMs, withVideo = true) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'download'), { recursive: true });
  if (withVideo) fs.writeFileSync(path.join(dir, 'download', 'video.mp4'), 'not really a video');
  const t = new Date(NOW - ageMs);
  fs.utimesSync(dir, t, t);
  return dir;
}

(async () => {
  await check('an old leftover folder goes, its video with it; a young one and other names stay', async () => {
    const root = fresh();
    const old = folder(root, `${PREFIX}aaaaaa`, 2 * DAY);
    const young = folder(root, `${PREFIX}bbbbbb`, 2 * 60 * 60 * 1000);
    const other = folder(root, 'mako-claude-other-cccccc', 5 * DAY);
    const r = await sweepClaudeVideoLeftovers({ tempRoot: root, now: NOW });
    assert.strictEqual(r.removed, 1);
    assert.strictEqual(fs.existsSync(old), false);
    assert.strictEqual(fs.existsSync(young), true);
    assert.strictEqual(fs.existsSync(other), true);
    assert.deepStrictEqual([r.skipped.young, r.failed.length], [1, 0]);
  });

  await check('just under a day old is kept (only more than a day goes)', async () => {
    const root = fresh();
    const edge = folder(root, `${PREFIX}edge00`, DAY - 5000);
    const r = await sweepClaudeVideoLeftovers({ tempRoot: root, now: NOW });
    assert.strictEqual(r.removed, 0);
    assert.strictEqual(fs.existsSync(edge), true);
  });

  await check('a link (a junction on Windows) with the name is left alone, and so is what it points to', async () => {
    const root = fresh();
    const target = folder(fresh(), 'precious', 3 * DAY);
    const link = path.join(root, `${PREFIX}link00`);
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    const t = new Date(NOW - 3 * DAY);
    try { fs.lutimesSync(link, t, t); } catch {}
    const r = await sweepClaudeVideoLeftovers({ tempRoot: root, now: NOW });
    assert.strictEqual(r.removed, 0);
    assert.strictEqual(r.skipped.notFolder, 1);
    assert.strictEqual(fs.existsSync(path.join(target, 'download', 'video.mp4')), true);
    assert.strictEqual(fs.lstatSync(link).isSymbolicLink(), true);
  });

  await check('a plain file with the name is left alone', async () => {
    const root = fresh();
    const file = path.join(root, `${PREFIX}file00`);
    fs.writeFileSync(file, 'x');
    const t = new Date(NOW - 3 * DAY);
    fs.utimesSync(file, t, t);
    const r = await sweepClaudeVideoLeftovers({ tempRoot: root, now: NOW });
    assert.deepStrictEqual([r.removed, r.skipped.notFolder, fs.existsSync(file)], [0, 1, true]);
  });

  await check('a folder a run of this Mako is using is never removed, however old', async () => {
    const root = fresh();
    const busy = folder(root, `${PREFIX}busy00`, 9 * DAY);
    const r = await sweepClaudeVideoLeftovers({ tempRoot: root, now: NOW, inUse: new Set([busy]) });
    assert.deepStrictEqual([r.removed, r.skipped.inUse, fs.existsSync(busy)], [0, 1, true]);
  });

  await check('a folder that can\'t be removed is named with its reason, and the rest still go', async () => {
    const root = fresh();
    const stuck = folder(root, `${PREFIX}stuck0`, 2 * DAY);
    const gone = folder(root, `${PREFIX}gone00`, 2 * DAY);
    const r = await sweepClaudeVideoLeftovers({
      tempRoot: root, now: NOW,
      removeDir: async (dir) => {
        if (dir === stuck) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
        fs.rmSync(dir, { recursive: true, force: true });
      },
    });
    assert.strictEqual(r.removed, 1);
    assert.deepStrictEqual(r.failed, [{ name: `${PREFIX}stuck0`, reason: 'EBUSY' }]);
    assert.strictEqual(fs.existsSync(gone), false);
    const lines = leftoverLogLines(r);
    assert.deepStrictEqual(lines.map((l) => l.kind), ['routine', 'error']);
    assert.match(lines[0].line, /removed 1 leftover Claude Video Scout folder \(older than a day\)/);
    assert.match(lines[1].line, new RegExp(`${PREFIX}stuck0 .*could not be removed \\(EBUSY\\); delete it by hand`));
  });

  await check('a temp folder that can\'t be read is an error, never "nothing to remove"', async () => {
    const r = await sweepClaudeVideoLeftovers({ tempRoot: path.join(fresh(), 'missing'), now: NOW });
    assert.strictEqual(r.error, 'ENOENT');
    const lines = leftoverLogLines(r);
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(lines[0].kind, 'error');
    assert.match(lines[0].line, /could not be read .*\(ENOENT\); none were removed/);
  });

  await check('nothing found: no log line', async () => {
    const r = await sweepClaudeVideoLeftovers({ tempRoot: fresh(), now: NOW });
    assert.deepStrictEqual(leftoverLogLines(r), []);
  });

  await check('a running analysis counts its folder as in use, and lets go of it at the end', async () => {
    const root = fresh();
    let seenDuringRun = null;
    let midRun = null;
    await assert.rejects(analyzeVideo({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', tempRoot: root, baseEnv: {}, signal: new AbortController().signal,
      verifyPolicy: () => ({ ok: true }), locate: (name) => name, progress: () => {},
      run: async (exe, args, opts) => {
        seenDuringRun = activeRunDirs.has(opts.cwd);
        // The sweep run now, mid-run with an old clock, leaves the folder alone.
        // Kept outside: analyzeVideo turns any throw in here into its own error, so an assert here can't fail the test.
        midRun = await sweepClaudeVideoLeftovers({ tempRoot: root, now: NOW + 9 * DAY, inUse: activeRunDirs });
        return { code: 1, stdout: '', stderr: 'not signed in' };
      },
    }));
    assert.strictEqual(seenDuringRun, true);
    assert.ok(midRun, 'the sweep ran during the analysis');
    assert.strictEqual(midRun.skipped.inUse, 1, JSON.stringify(midRun));
    assert.strictEqual(midRun.removed, 0, 'the folder in use was not removed');
    assert.strictEqual(activeRunDirs.size, 0);
    assert.deepStrictEqual(fs.readdirSync(root), []);
  });

  await check('main.js runs the sweep once, after the first page loads, with the runs in use', async () => {
    const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    assert.match(src, /require\('\.\/claude-video-scout-leftovers'\)/);
    assert.match(src, /createWindow\(\);\r?\n[\s\S]{0,300}win\.webContents\.once\('did-finish-load', \(\) => \{\r?\n\s*claudeVideoLeftovers\.sweepClaudeVideoLeftovers\(\{ inUse: claudeVideoScoutMod\.activeRunDirs \}\)/);
    assert.match(src, /leftoverLogLines\(result\)\) tlog\(line, kind\)/);
  });

  process.stdout.write(`\nclaude-video-scout-leftovers: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})();
