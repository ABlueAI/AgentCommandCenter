'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { after, test: runTest } = require('node:test');

// Count each case so the gate's total includes this suite (app/test-summary-formats.test.js).
let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`close-diagnostics: ${passed} passed, ${failed} failed\n`));

const diag = require('./close-diagnostics');

const LISTING = [
  '1 0 init',
  '100 1 electron.exe',
  '101 100 electron.exe',
  '102 100 powershell.exe',
  '103 102 node.exe',
  '104 103 conhost.exe',
  '200 1 unrelated.exe',
  'not a process line',
  '',
].join('\r\n');

test('a process listing parses into rows and skips lines that do not fit', () => {
  const rows = diag.parseProcessRows(LISTING);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[1], { pid: 100, ppid: 1, name: 'electron.exe' });
  assert.deepEqual(diag.parseProcessRows('  7   3   name with spaces  '), [{ pid: 7, ppid: 3, name: 'name with spaces' }]);
  assert.deepEqual(diag.parseProcessRows(undefined), []);
});

test('the tree is the root and everything under it, breadth first, and never an unrelated process', () => {
  const tree = diag.descendants(diag.parseProcessRows(LISTING), 100);
  assert.deepEqual(tree.map((r) => r.pid), [100, 101, 102, 103, 104]);
  assert.deepEqual(diag.descendants(diag.parseProcessRows(LISTING), 999), [], 'an unknown root has no tree');
  // A cycle in the listing (pid reuse) is taken once and ends.
  const cyclic = diag.parseProcessRows('5 6 a\n6 5 b');
  assert.deepEqual(diag.descendants(cyclic, 5).map((r) => r.pid), [5, 6]);
});

test('the process-list command is PowerShell CIM on Windows and ps elsewhere', () => {
  const win = diag.processListCommand('win32');
  assert.equal(win.file, 'powershell.exe');
  assert.match(win.args.join(' '), /Get-CimInstance Win32_Process/);
  assert.deepEqual(diag.processListCommand('linux'), { file: 'ps', args: ['-A', '-o', 'pid=,ppid=,comm='] });
});

test('the report names what is alive, the windows and main\'s last lines, and a short summary', () => {
  let called = null;
  const exec = (file, args, opts) => { called = { file, args, opts }; return LISTING; };
  const mainOut = Array.from({ length: 30 }, (_, n) => `line ${n}`).join('\n') + '\n\n[process-tree] shutdown: ' + 'x'.repeat(500);
  const r = diag.describeStuckClose({ pid: 100, windowUrls: ['file:///app/index.html'], mainOut, platform: 'win32', exec });
  assert.equal(called.file, 'powershell.exe');
  assert.equal(called.opts.timeout, diag.PROCESS_LIST_TIMEOUT_MS, 'the listing itself is time-bounded');
  assert.equal(r.summary, '5 process(es) alive: electron.exe, powershell.exe, node.exe, conhost.exe');
  assert.ok(r.lines.includes('process tree under 100: 5 alive'));
  assert.ok(r.lines.includes('  103 (parent 102) node.exe'));
  assert.ok(!r.lines.some((l) => l.includes('unrelated')), 'an unrelated process is never listed');
  assert.ok(r.lines.includes('windows: 1 open') && r.lines.includes('  file:///app/index.html'));
  const tailAt = r.lines.findIndex((l) => l.startsWith("main's last"));
  assert.equal(r.lines[tailAt], `main's last ${diag.MAX_TAIL_LINES} log line(s):`);
  const tail = r.lines.slice(tailAt + 1);
  assert.equal(tail.length, diag.MAX_TAIL_LINES);
  assert.ok(tail[tail.length - 1].startsWith('  [process-tree] shutdown:'), 'the last line main wrote is last');
  assert.ok(tail.every((l) => l.length <= diag.MAX_LINE_CHARS + 2), 'each line is bounded');
});

test('a long tree is capped, and says how many more there were', () => {
  const rows = ['1 0 root'].concat(Array.from({ length: 60 }, (_, n) => `${n + 2} 1 child${n}`)).join('\n');
  const r = diag.describeStuckClose({ pid: 1, windowUrls: [], mainOut: '', exec: () => rows, platform: 'linux' });
  assert.ok(r.lines.includes('process tree under 1: 61 alive'));
  assert.ok(r.lines.includes(`  ... and ${61 - diag.MAX_PROCESSES} more`));
  assert.ok(r.lines.includes('windows: 0 open'));
});

test('a part that cannot be read says why, and describing never throws', () => {
  const failing = () => { throw new Error('spawn powershell.exe ENOENT\nmore'); };
  const r = diag.describeStuckClose({ pid: 100, windowUrls: null, mainOut: undefined, exec: failing, platform: 'win32' });
  assert.equal(r.summary, 'process tree unavailable (spawn powershell.exe ENOENT)');
  assert.ok(r.lines.includes('windows: unavailable'));
  assert.ok(r.lines.includes("main's last 0 log line(s):"));
  for (const pid of [undefined, 0, -1, 1.5, '100']) {
    const n = diag.describeStuckClose({ pid, exec: () => LISTING });
    assert.equal(n.summary, 'process tree unavailable (no process id)', 'pid ' + JSON.stringify(pid));
  }
  const gone = diag.describeStuckClose({ pid: 999, windowUrls: [], exec: () => LISTING });
  assert.equal(gone.summary, 'no process left alive');
});

test('on this machine, the real process list finds a live child and its grandchild by name', async () => {
  // A node parent that starts a node grandchild and waits; both stay alive until killed.
  const script = "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});"
    + "process.stdout.write(String(c.pid)+'\\n');setTimeout(()=>{},60000);";
  const parent = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const grandchild = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('the fixture never started its child')), 15000);
      parent.stdout.once('data', (b) => { clearTimeout(t); resolve(Number(String(b).trim())); });
    });
    const r = diag.describeStuckClose({ pid: parent.pid, windowUrls: [], mainOut: '' });
    assert.ok(!/unavailable/.test(r.summary), r.summary);
    const pids = r.lines.filter((l) => /^ {2}\d+ \(parent/.test(l)).map((l) => Number(l.trim().split(' ')[0]));
    assert.ok(pids.includes(parent.pid), 'the root is listed: ' + r.lines.join(' | '));
    assert.ok(pids.includes(grandchild), 'its child is listed: ' + r.lines.join(' | '));
    assert.match(r.summary, new RegExp(path.basename(process.execPath, path.extname(process.execPath)), 'i'));
    try { process.kill(grandchild); } catch { /* already gone */ }
  } finally {
    parent.kill();
  }
});

test('cut-checks.js describes a stuck copy before it kills it, and puts the summary in the failed check', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, 'cut-checks.js'), 'utf8');
  const close = src.slice(src.indexOf('m.close = async () => {'), src.indexOf('// Main\'s own console lines'));
  assert.ok(close.length > 0, 'the close helper is found');
  const describeAt = close.indexOf('closeDiagnostics.describeStuckClose({ pid: proc.pid, windowUrls, mainOut: m.mainOut })');
  const killAt = close.indexOf('proc.kill()');
  assert.ok(describeAt !== -1 && killAt !== -1 && describeAt < killAt, 'the report is taken before the kill');
  assert.ok(close.indexOf('if (closed === null) return;') < describeAt, 'only when the close did not finish');
  assert.match(close, /for \(const line of diag\.lines\) process\.stdout\.write/, 'the full report goes to the log');
  assert.match(close, /copy closed cleanly`, false, `\$\{closed\}; \$\{killed\}\$\{diag \? `; \$\{diag\.summary\}` : ''\}`/,
    'the failed check keeps the timeout and the kill first, then the summary');
});
